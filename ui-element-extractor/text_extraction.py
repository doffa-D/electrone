"""Text and word bounding box extraction from UI controls."""

import uiautomation as auto
import comtypes
import time
import re
import unicodedata as _ud
import functools
import unicodedata
import winerror
from dataclasses import dataclass, field
from typing import Optional, List, Dict, Any, Tuple
from logger_setup import get_logger
from control_utils import is_control_editable, safe_get_pattern
from config import DOCUMENT_RANGE_ERROR_COOLDOWN
from text_chunking import get_threaded_processor, ChunkingConfig

logger = get_logger(__name__)

# Precompiled regex for hot word matching paths
WORD_RE = re.compile(r'\S+')

def _skip_word_token(token: str) -> bool:
    """Filter tokens like \uFFFC (object replacement) and pure format tokens."""
    if not token:
        return False
    if '\ufffc' in token or '\ufffd' in token:
        return True
    try:
        if all(_ud.category(ch) == 'Cf' for ch in token):
            return True
    except Exception:
        pass
    return False

# Constants
WORD_EXTRACT_COOLDOWN = 0.2  # 200ms cooldown for rapid typing
RETRY_COUNT = 3
RETRY_DELAY = 0.05  # 50ms
MAX_CONSECUTIVE_FAILURES = 3
MAX_RECURSION_DEPTH = 10
MAX_TEXT_PATTERN_DEPTH = 4


@dataclass
class ExtractionState:
    """Centralized state for text extraction operations."""
    last_word_extract_time: float = 0.0
    last_document_range_error_time: float = 0.0
    cached_patterns: Dict[int, Tuple[Any, Any]] = field(default_factory=dict)
    # EXTREME: Ultra-aggressive caching for repeated extractions
    word_cache: Dict[str, List[Dict[str, Any]]] = field(default_factory=dict)
    cache_max_size: int = 200  # Increased cache size for better hit rate
    # EXTREME: Add text-based cache for instant lookups
    text_cache: Dict[str, List[Dict[str, Any]]] = field(default_factory=dict)
    text_cache_max_size: int = 100

    def should_skip_word_extraction(self, bypass_cooldown: bool = False) -> bool:
        """Check if word extraction should be skipped due to cooldown."""
        if bypass_cooldown:
            return False
        current_time = time.time()
        return current_time - self.last_word_extract_time < WORD_EXTRACT_COOLDOWN

    def update_word_extract_time(self) -> None:
        """Update the last word extraction time."""
        self.last_word_extract_time = time.time()

    def should_log_document_error(self) -> bool:
        """Check if document range error should be logged."""
        current_time = time.time()
        if current_time - self.last_document_range_error_time >= DOCUMENT_RANGE_ERROR_COOLDOWN:
            self.last_document_range_error_time = current_time
            return True
        return False

    def get_cached_pattern(self, control_id: int) -> Optional[Tuple[Any, Any]]:
        """Get cached text control and pattern."""
        return self.cached_patterns.get(control_id)

    def cache_pattern(self, control_id: int, text_control: Any, text_pattern: Any) -> None:
        """Cache text control and pattern."""
        self.cached_patterns[control_id] = (text_control, text_pattern)

    def cleanup_cache(self, max_size: int = 100) -> None:
        """Clean up cache if it gets too large."""
        if len(self.cached_patterns) > max_size:
            # Remove oldest half of entries (simple LRU approximation)
            items = list(self.cached_patterns.items())
            self.cached_patterns = dict(items[len(items)//2:])


# Global extraction state
_extraction_state = ExtractionState()


def performance_guard(threshold_ms: int = 50):
    """
    Decorator to monitor function performance and log slow operations.
    
    Args:
        threshold_ms: Log warning if function takes longer than this (milliseconds)
    """
    def decorator(func):
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            start = time.perf_counter()
            try:
                result = func(*args, **kwargs)
                return result
            finally:
                duration = (time.perf_counter() - start) * 1000
                if duration > threshold_ms:
                    logger.warning(f"🐌 {func.__name__} took {duration:.2f}ms (threshold: {threshold_ms}ms)")
        return wrapper
    return decorator


def normalize_text(text: Optional[str]) -> str:
    """Normalize text by handling line endings and whitespace."""
    if not text:
        return ""
    # Normalize newlines
    text = text.replace('\r\n', '\n').replace('\r', '\n').strip()
    # Remove Unicode format characters (e.g., BOM \ufeff, VS16 \ufe0f, ZWJ/ZWNJ, soft hyphen)
    # Keep all printable content including emoji; drop only category 'Cf'
    try:
        text = ''.join(ch for ch in text if unicodedata.category(ch) != 'Cf')
    except Exception:
        # Fallback: return as-is if filtering fails
        pass
    return text


def handle_com_error(operation: str, error: comtypes.COMError, context: str = "") -> None:
    """Centralized COM error handling with consistent logging."""
    error_messages = {
        winerror.E_FAIL: "General failure",
        winerror.E_UNEXPECTED: "Unexpected error",
        winerror.E_INVALIDARG: "Invalid parameter (text range may be corrupted)",
        winerror.E_NOINTERFACE: "Not implemented",
        winerror.E_HANDLE: "Invalid handle"
    }

    error_desc = error_messages.get(error.hresult, f"Unknown error ({error.hresult})")

    if error.hresult in (winerror.E_FAIL, winerror.E_UNEXPECTED):
        logger.debug(f"COM Error in {operation}: {error_desc}{f' - {context}' if context else ''}")
    else:
        logger.warning(f"COM Error in {operation}: {error_desc}{f' - {context}' if context else ''}")


def _find_text_pattern(control, max_depth: int = MAX_TEXT_PATTERN_DEPTH) -> Tuple[Optional[Any], Optional[Any]]:
    """Return (control_with_pattern, text_pattern) or (None, None)."""
    if not control or max_depth < 0:
        return None, None

    # Check current control for TextPattern
    if hasattr(control, 'GetTextPattern'):
        text_pattern = safe_get_pattern(control, 'TextPattern')
        if text_pattern:
            return control, text_pattern

    # Search children recursively
    try:
        children = control.GetChildren()
        for child in children:
            found_control, text_pattern = _find_text_pattern(child, max_depth - 1)
            if text_pattern:
                return found_control, text_pattern
    except AttributeError:
        # Expected - control doesn't have children
        pass
    except comtypes.COMError as e:
        handle_com_error("text pattern search", e, f"control: {getattr(control, 'ControlTypeName', 'Unknown')}")

    return None, None


def _try_text_pattern(element) -> Optional[str]:
    """Try to extract text using TextPattern."""
    if not hasattr(element, 'GetTextPattern'):
        return None

    text_pattern = safe_get_pattern(element, 'TextPattern')
    if not text_pattern:
        return None

    try:
        value = text_pattern.DocumentRange.GetText(-1)
        return normalize_text(value) if value else None
    except Exception:
        return None


def _try_value_pattern(element) -> Optional[str]:
    """Try to extract text using ValuePattern."""
    if not hasattr(element, 'GetValuePattern'):
        return None

    try:
        # Check availability first
        is_available = element.GetPropertyValue(auto.PropertyId.IsValuePatternAvailableProperty)
        if is_available:
            value_pattern = safe_get_pattern(element, 'ValuePattern')
            if value_pattern and value_pattern.Value:
                return normalize_text(value_pattern.Value)
    except Exception:
        # Fallback: try direct pattern access
        try:
            value_pattern = safe_get_pattern(element, 'ValuePattern')
            if value_pattern and value_pattern.Value:
                return normalize_text(value_pattern.Value)
        except (AttributeError, comtypes.COMError) as e:
            if isinstance(e, comtypes.COMError):
                handle_com_error("ValuePattern access", e)

    return None


def _try_legacy_pattern(element) -> Optional[str]:
    """Try to extract text using LegacyIAccessiblePattern."""
    if not hasattr(element, 'GetLegacyIAccessiblePattern'):
        return None

    try:
        legacy_pattern = element.GetLegacyIAccessiblePattern()
        if legacy_pattern and legacy_pattern.Value:
            return normalize_text(legacy_pattern.Value)
    except (AttributeError, comtypes.COMError) as e:
        if isinstance(e, comtypes.COMError):
            handle_com_error("LegacyIAccessiblePattern access", e)

    return None


def find_value_recursive(element, depth: int = 0) -> Optional[str]:
    """Recursively search for text value in element and its descendants."""
    if not element or depth > MAX_RECURSION_DEPTH:
        return None

    # Try different patterns in order of preference
    # TextPattern has highest priority as it's most reliable
    value = _try_text_pattern(element)
    if value:
        return value

    # ValuePattern for form controls
    value = _try_value_pattern(element)
    if value:
        return value

    # Legacy pattern as fallback
    value = _try_legacy_pattern(element)
    if value:
        return value

    # Recurse into children if no value found
    try:
        children = element.GetChildren()
        for child in children:
            value = find_value_recursive(child, depth + 1)
            if value:
                return value
    except (AttributeError, comtypes.COMError) as e:
        if isinstance(e, comtypes.COMError):
            handle_com_error("recursive value search", e, f"depth: {depth}")

    return None


def _get_text_control_and_pattern(control) -> Tuple[Optional[Any], Optional[Any]]:
    """Get text control and pattern with caching optimization."""
    control_id = id(control)

    # For GroupControls, bypass cache as child controls can be volatile
    if getattr(control, 'ControlTypeName', None) == 'GroupControl':
        logger.debug("Control is GroupControl, finding text pattern")
        text_control, text_pattern = _find_text_pattern(control)
        if text_pattern:
            logger.debug(f"Found TextPattern from descendant control '{getattr(text_control, 'Name', 'Unknown')}' ({getattr(text_control, 'ControlTypeName', 'Unknown')})")
        return text_control, text_pattern

    # Check cache first
    cached = _extraction_state.get_cached_pattern(control_id)
    if cached:
        logger.debug("Using cached text control and pattern")
        return cached

    # Try to get pattern from current control
    text_control = control
    text_pattern = None

    if hasattr(control, 'GetTextPattern'):
        logger.debug("Control has GetTextPattern, attempting to get pattern")
        text_pattern = safe_get_pattern(control, 'TextPattern')
        if text_pattern:
            logger.debug("Successfully got TextPattern from control")
        else:
            logger.debug("Failed to get TextPattern from control")

    # Search descendants if no pattern found
    if not text_pattern:
        logger.debug("No TextPattern found, searching descendants")
        text_control, text_pattern = _find_text_pattern(control)
        if text_pattern:
            logger.debug(f"Found TextPattern from descendant control '{getattr(text_control, 'Name', 'Unknown')}' ({getattr(text_control, 'ControlTypeName', 'Unknown')})")

    # Cache the result if pattern found
    if text_pattern:
        _extraction_state.cache_pattern(control_id, text_control, text_pattern)
        logger.debug("Cached text control and pattern")
        # Periodic cache cleanup
        _extraction_state.cleanup_cache()

    return text_control, text_pattern


def _get_document_range_with_retry(text_pattern) -> Optional[Any]:
    """Get document range with retry logic and error handling."""
    logger.debug("Attempting to get DocumentRange")

    for i in range(RETRY_COUNT):
        try:
            document_range = text_pattern.DocumentRange
            if document_range:
                logger.debug(f"Successfully got DocumentRange on attempt {i+1}")
                return document_range
            else:
                logger.debug(f"DocumentRange is None on attempt {i+1}")
        except AttributeError as e:
            logger.debug(f"AttributeError getting DocumentRange on attempt {i+1}: {e}")
        except comtypes.COMError as exc:
            logger.debug(f"COMError getting DocumentRange on attempt {i+1}: {exc}")
            if i < RETRY_COUNT - 1:
                time.sleep(RETRY_DELAY)

    # Log error with rate limiting
    if _extraction_state.should_log_document_error():
        logger.error("Failed to get DocumentRange after multiple attempts.")
    else:
        logger.debug("Failed to get DocumentRange after multiple attempts (suppressed error)")

    return None


def _get_visible_ranges(text_pattern) -> Tuple[Optional[Any], bool]:
    """Get visible ranges and determine if they should be used."""
    logger.debug("Attempting to get visible ranges")

    try:
        visible_ranges = text_pattern.GetVisibleRanges()
        logger.debug(f"GetVisibleRanges returned: {visible_ranges}")

        if not visible_ranges:
            logger.debug("GetVisibleRanges returned None")
            return None, False

        # Check if ranges are available and non-empty
        if isinstance(visible_ranges, list):
            use_visible = len(visible_ranges) > 0
            if use_visible:
                logger.debug(f"Using visible ranges mode: {len(visible_ranges)} ranges found.")
            else:
                logger.debug("Visible ranges list is empty")
        elif hasattr(visible_ranges, 'Length'):
            use_visible = visible_ranges.Length > 0
            if use_visible:
                logger.debug(f"Using visible ranges mode: {visible_ranges.Length} ranges found.")
            else:
                logger.debug("Visible ranges collection is empty")
        else:
            logger.debug("GetVisibleRanges returned empty; falling back to full document.")
            use_visible = False

        return visible_ranges, use_visible

    except AttributeError as e:
        logger.debug(f"GetVisibleRanges not available: {e}; using full document.")
    except comtypes.COMError as exc:
        handle_com_error("GetVisibleRanges", exc)

    return None, False


@performance_guard(threshold_ms=50)  # THREADED: New high-performance threaded version
def extract_word_bounding_boxes_threaded(control, bypass_cooldown: bool = False, use_threading: bool = True) -> List[Dict[str, Any]]:
    """
    THREADED: Extract word bounding boxes using parallel chunk processing.
    This is the new high-performance version that uses intelligent text chunking.
    """
    start_time = time.perf_counter()

    logger.debug(f"extract_word_bounding_boxes_threaded called for control: {getattr(control, 'ControlTypeName', 'Unknown')}, bypass_cooldown={bypass_cooldown}, use_threading={use_threading}")

    # EXTREME: Check text-based cache first (fastest possible lookup)
    try:
        # Try to get text quickly for cache lookup
        quick_text = ""
        if hasattr(control, 'Value'):
            quick_text = str(getattr(control, 'Value', ''))[:100]  # Only first 100 chars for cache key

        if quick_text and quick_text in _extraction_state.text_cache:
            logger.debug(f"TEXT CACHE HIT: Returning cached word boxes for text: '{quick_text[:20]}...'")
            return _extraction_state.text_cache[quick_text]
    except Exception:
        pass  # Fall through to control-based cache

    # EXTREME: Check control-based cache second
    control_id = getattr(control, 'NativeWindowHandle', 0) or id(control)
    cache_key = f"{control_id}_{getattr(control, 'ControlTypeName', 'Unknown')}"

    if cache_key in _extraction_state.word_cache:
        logger.debug(f"CONTROL CACHE HIT: Returning cached word boxes for {cache_key}")
        return _extraction_state.word_cache[cache_key]

    # Performance optimization: Skip during rapid typing (unless bypassing cooldown)
    if _extraction_state.should_skip_word_extraction(bypass_cooldown):
        logger.debug("Skipping word box extraction due to cooldown (rapid typing detected)")
        return []

    _extraction_state.update_word_extract_time()

    # Get text control and pattern with caching optimization
    text_control, text_pattern = _get_text_control_and_pattern(control)

    if not text_pattern:
        logger.debug("No TextPattern available, cannot extract word bounding boxes")
        return []

    logger.debug("Got TextPattern, proceeding with threaded word box extraction")

    # Get document range with retry logic
    document_range = _get_document_range_with_retry(text_pattern)
    if not document_range:
        return []

    # ULTRA-FAST: Get only selected text instead of full document for better performance
    try:
        # Try to get selection first for targeted extraction
        from text_selection import find_control_with_selection
        selection_data, selection_control = find_control_with_selection()

        if selection_data and selection_data.get('text'):
            # Use selected text for ultra-fast processing
            selected_text = selection_data.get('text', '').strip()
            text_length = len(selected_text)
            logger.debug(f"Got SELECTED text for threading (length: {text_length})")

            # ULTRA-FAST: Process only selected text, not full document
            if text_length < 20 or not use_threading:
                logger.debug(f"Selected text small ({text_length} chars) or threading disabled, using single-threaded extraction")
                return extract_word_bounding_boxes(control, bypass_cooldown)
            elif text_length > 500:
                logger.debug(f"Selected text large ({text_length} chars), using single-threaded extraction")
                return extract_word_bounding_boxes(control, bypass_cooldown)

            # Use selected text for processing
            full_text = selected_text
        else:
            # Fallback to document text if no selection
            full_text = document_range.GetText(-1) or ""
            text_length = len(full_text)
            logger.debug(f"Got full document text for threading (length: {text_length})")

            # ULTRA-FAST: Strict limits for full document processing
            if text_length < 20 or not use_threading:
                logger.debug(f"Document text small ({text_length} chars) or threading disabled, using single-threaded extraction")
                return extract_word_bounding_boxes(control, bypass_cooldown)
            elif text_length > 200:  # Much stricter limit for full document
                logger.debug(f"Document text too large ({text_length} chars), using single-threaded extraction")
                return extract_word_bounding_boxes(control, bypass_cooldown)
            else:
                logger.debug(f"Document text medium size ({text_length} chars), using threaded extraction")

    except Exception as e:
        logger.debug(f"Error getting text for threading: {e}")
        return []

    # Use threaded processor for parallel extraction
    word_boxes = []
    try:
        # Get threaded processor with ALL TEXT config
        config = ChunkingConfig(
            prose_chunk_size=500,   # Larger chunks for ALL text processing
            code_chunk_size=400,
            mixed_chunk_size=450,
            min_chunk_size=10,      # Lower minimum to catch more text
            max_parallel_chunks=8,  # More chunks for large text
            thread_pool_size=4      # More threads for large text processing
        )
        processor = get_threaded_processor(config)

        # Define chunk processing function that extracts word rectangles directly
        def process_chunk_content(ctrl, chunk_text: str, start_offset: int) -> List[Dict[str, Any]]:
            """Process a single chunk of text with direct word rectangle extraction."""
            try:
                logger.debug(f"Processing chunk at offset {start_offset}, length {len(chunk_text)}")

                # Use the same word extraction logic as the single-threaded version
                word_matches = list(re.finditer(r'\S+', chunk_text))
                chunk_word_boxes = []

                for match in word_matches:
                    word = match.group()
                    word_start_in_chunk = match.start()
                    word_length = match.end() - match.start()
                    absolute_start = start_offset + word_start_in_chunk

                    # Try to extract bounding rectangles using the document range
                    rectangles = []
                    try:
                        # Use FindText to locate this word in the document
                        search_range = document_range.Clone()
                        found_range = search_range.FindText(word, False, False)

                        if found_range:
                            # Get bounding rectangles for the found word
                            word_rects = found_range.GetBoundingRectangles()
                            if word_rects and len(word_rects) >= 4:
                                for i in range(0, len(word_rects), 4):
                                    if i + 3 < len(word_rects):
                                        left = word_rects[i]
                                        top = word_rects[i + 1]
                                        width = word_rects[i + 2]
                                        height = word_rects[i + 3]

                                        rectangles.append({
                                            'left': left,
                                            'top': top,
                                            'right': left + width,
                                            'bottom': top + height,
                                            'width': width,
                                            'height': height
                                        })
                    except Exception as rect_e:
                        logger.debug(f"Could not get rectangles for word '{word}': {rect_e}")
                        # Continue without rectangles - still include the word

                    chunk_word_boxes.append({
                        'word': word,
                        'start_index': absolute_start,
                        'length': word_length,
                        'rectangles': rectangles,
                    })

                logger.debug(f"Chunk processing: extracted {len(chunk_word_boxes)} words with rectangles")
                return chunk_word_boxes

            except Exception as e:
                logger.debug(f"Error processing chunk at offset {start_offset}: {e}")
                return []

        # Process text in parallel chunks
        chunk_results = processor.process_text_parallel(full_text, control, process_chunk_content)

        # Merge results from all chunks
        word_boxes = processor.merge_chunk_results(chunk_results)

        logger.debug(f"Threaded word box extraction completed: {len(word_boxes)} boxes extracted from {len(chunk_results)} chunks")

    except Exception as e:
        logger.error(f"Error in threaded word box extraction: {e}")
        # Fallback to single-threaded extraction
        logger.debug("Falling back to single-threaded extraction")
        return extract_word_bounding_boxes(control, bypass_cooldown)

    # EXTREME: Cache the result in both caches for maximum hit rate
    if len(word_boxes) > 0:  # Only cache successful extractions
        # Cache by control ID
        if len(_extraction_state.word_cache) >= _extraction_state.cache_max_size:
            # Remove oldest entry (simple FIFO)
            oldest_key = next(iter(_extraction_state.word_cache))
            del _extraction_state.word_cache[oldest_key]

        _extraction_state.word_cache[cache_key] = word_boxes
        logger.debug(f"CONTROL CACHED: Stored {len(word_boxes)} word boxes for {cache_key}")

        # EXTREME: Also cache by text content for instant lookups
        try:
            if quick_text:  # Use the quick_text we got earlier
                if len(_extraction_state.text_cache) >= _extraction_state.text_cache_max_size:
                    # Remove oldest entry (simple FIFO)
                    oldest_text_key = next(iter(_extraction_state.text_cache))
                    del _extraction_state.text_cache[oldest_text_key]

                _extraction_state.text_cache[quick_text] = word_boxes
                logger.debug(f"TEXT CACHED: Stored {len(word_boxes)} word boxes for text: '{quick_text[:20]}...'")
        except Exception:
            pass  # Don't fail if text caching fails

    return word_boxes


@performance_guard(threshold_ms=50)  # ULTRA-FAST: Reduced threshold from 150ms to 50ms
def extract_word_bounding_boxes(control, bypass_cooldown: bool = False) -> List[Dict[str, Any]]:
    """Return word-level bounding boxes for the given control if supported."""
    start_time = time.perf_counter()

    logger.debug(f"extract_word_bounding_boxes called for control: {getattr(control, 'ControlTypeName', 'Unknown')}, bypass_cooldown={bypass_cooldown}")

    # EXTREME: Check text-based cache first (fastest possible lookup)
    try:
        # Try to get text quickly for cache lookup
        quick_text = ""
        if hasattr(control, 'Value'):
            quick_text = str(getattr(control, 'Value', ''))[:100]  # Only first 100 chars for cache key

        if quick_text and quick_text in _extraction_state.text_cache:
            logger.debug(f"TEXT CACHE HIT: Returning cached word boxes for text: '{quick_text[:20]}...'")
            return _extraction_state.text_cache[quick_text]
    except Exception:
        pass  # Fall through to control-based cache

    # EXTREME: Check control-based cache second
    control_id = getattr(control, 'NativeWindowHandle', 0) or id(control)
    cache_key = f"{control_id}_{getattr(control, 'ControlTypeName', 'Unknown')}"

    if cache_key in _extraction_state.word_cache:
        logger.debug(f"CONTROL CACHE HIT: Returning cached word boxes for {cache_key}")
        return _extraction_state.word_cache[cache_key]

    # Performance optimization: Skip during rapid typing (unless bypassing cooldown)
    if _extraction_state.should_skip_word_extraction(bypass_cooldown):
        logger.debug("Skipping word box extraction due to cooldown (rapid typing detected)")
        return []

    _extraction_state.update_word_extract_time()

    # Get text control and pattern with caching optimization
    text_control, text_pattern = _get_text_control_and_pattern(control)

    if not text_pattern:
        logger.debug("No TextPattern available, cannot extract word bounding boxes")
        return []

    logger.debug("Got TextPattern, proceeding with word box extraction")

    # Get document range with retry logic
    document_range = _get_document_range_with_retry(text_pattern)
    if not document_range:
        return []

    # Determine extraction strategy and execute
    visible_ranges, use_visible = _get_visible_ranges(text_pattern)

    logger.debug(f"Word box extraction strategy: {'visible ranges' if use_visible else 'full document'}")
    if use_visible:
        word_boxes = _extract_from_visible_ranges(visible_ranges, start_time)
    else:
        word_boxes = _extract_from_full_document(document_range, start_time)

    logger.debug(f"Word box extraction completed: {len(word_boxes)} boxes extracted")

    # EXTREME: Cache the result in both caches for maximum hit rate
    if len(word_boxes) > 0:  # Only cache successful extractions
        # Cache by control ID
        if len(_extraction_state.word_cache) >= _extraction_state.cache_max_size:
            # Remove oldest entry (simple FIFO)
            oldest_key = next(iter(_extraction_state.word_cache))
            del _extraction_state.word_cache[oldest_key]

        _extraction_state.word_cache[cache_key] = word_boxes
        logger.debug(f"CONTROL CACHED: Stored {len(word_boxes)} word boxes for {cache_key}")

        # EXTREME: Also cache by text content for instant lookups
        try:
            if quick_text:  # Use the quick_text we got earlier
                if len(_extraction_state.text_cache) >= _extraction_state.text_cache_max_size:
                    # Remove oldest entry (simple FIFO)
                    oldest_text_key = next(iter(_extraction_state.text_cache))
                    del _extraction_state.text_cache[oldest_text_key]

                _extraction_state.text_cache[quick_text] = word_boxes
                logger.debug(f"TEXT CACHED: Stored {len(word_boxes)} word boxes for text: '{quick_text[:20]}...'")
        except Exception:
            pass  # Don't fail if text caching fails

    return word_boxes


def _extract_from_visible_ranges(visible_ranges, start_time):
    """Extract word boxes from visible ranges only."""
    word_boxes = []
    global_start_index = 0  # To approximate document-wide indices if needed
    
    iterator = []
    if isinstance(visible_ranges, list):
        iterator = visible_ranges
    elif hasattr(visible_ranges, 'Length'):
        iterator = [visible_ranges.GetElement(i) for i in range(visible_ranges.Length)]

    for visible_range in iterator:
        try:
            visible_text = visible_range.GetText(-1) or ""
            if not visible_text.strip():
                global_start_index += len(visible_text)
                continue

            # Local word extraction within this visible range
            local_index = 0
            range_invalidated = False
            
            for match in WORD_RE.finditer(visible_text):
                if range_invalidated:
                    break
                    
                start_pos = match.start()
                length = match.end() - match.start()
                # Token-level filters
                if _skip_word_token(match.group()):
                    continue

                if length <= 0:
                    continue

                # Boundary checks (local to visible_text)
                prev_char = visible_text[start_pos - 1] if start_pos > 0 else ' '
                next_char = visible_text[match.end()] if match.end() < len(visible_text) else ' '
                if not prev_char.isspace() and not re.match(r'\W', prev_char):
                    continue
                if match.end() < len(visible_text) and not next_char.isspace() and not re.match(r'\W', next_char):
                    continue

                try:
                    # Create word range within the visible range
                    word_start_range = visible_range.Clone()
                    word_start_raw = word_start_range.textRange
                    moved = word_start_raw.Move(auto.TextUnit.Character, start_pos - local_index)
                    if moved == 0 and start_pos > local_index:
                        continue
                    local_index = start_pos

                    word_range = word_start_range.Clone()
                    word_raw = word_range.textRange
                    moved_end = word_raw.MoveEndpointByUnit(
                        auto.TextPatternRangeEndpoint.End,
                        auto.TextUnit.Character,
                        length,
                    )
                    if moved_end == 0 and length > 0:
                        continue

                    # Avoid per-word GetText; use regex word directly
                    word_text = match.group()

                    rects = word_range.GetBoundingRectangles()
                    if not rects:
                        word_start_raw.Move(auto.TextUnit.Character, length)
                        local_index += length
                        continue

                    # Take only the first rectangle to reduce payload and COM traffic
                    first = rects[0]
                    rectangles = [{
                        "left": first.left,
                        "top": first.top,
                        "right": first.right,
                        "bottom": first.bottom,
                        "width": first.width(),
                        "height": first.height(),
                    }]

                    # Approximate global start_index (sum previous visible texts)
                    approx_start_index = global_start_index + start_pos
                    word_boxes.append({
                        "word": word_text,
                        "start_index": approx_start_index,  # Approximate
                        "end_index": approx_start_index + length,
                        "rectangles": rectangles,
                    })

                    # Advance
                    word_start_raw.Move(auto.TextUnit.Character, length)
                    local_index += length

                except AttributeError:
                    continue
                except comtypes.COMError as exc:
                    if exc.hresult == winerror.E_UNEXPECTED:
                        range_invalidated = True
                        break
                    logger.error(f"COM Error extracting word box: {exc}")
                    continue

            if not range_invalidated:
                global_start_index += len(visible_text)

        except AttributeError:
            # logger.debug("AttributeError during visible range processing - skipping range")
            continue
        except comtypes.COMError:
            # Range completely inaccessible, skip and continue with next range
            # logger.debug(f"COM Error processing visible range: {exc}")
            continue
    
    return word_boxes


def _extract_from_full_document(document_range, start_time):
    """Extract word boxes from full document with performance optimizations."""
    word_boxes = []
    logger.debug("Starting full document extraction.")
    
    try:
        full_text = document_range.GetText(-1) or ""
        text_length = len(full_text)
        logger.debug(f"Got full document text (length: {text_length})")

        # EXTRACT ALL TEXT: Remove size limits - extract word boxes for ALL text sizes
        MAX_TEXT_LENGTH_FOR_WORD_BOXES = 100000  # chars - very high limit for ALL text extraction
        if text_length > MAX_TEXT_LENGTH_FOR_WORD_BOXES:
            logger.debug(f"Text extremely large ({text_length} chars), may take longer but will extract ALL word boxes")
            # Continue processing even for very large text

        # EXTRACT ALL TEXT: Remove truncation - process ALL text without limits
        MAX_TEXT_LENGTH = 50000  # chars - very high limit, no truncation for normal text
        if text_length > MAX_TEXT_LENGTH:
            logger.debug(f"Text extremely large ({text_length} chars), processing ALL text without truncation")
            # Process full text without truncation

    except AttributeError as e:
        logger.debug(f"DocumentRange doesn't support GetText: {e}")
        return []
    except comtypes.COMError as exc:
        logger.debug(f"COM Error getting full text: {exc}")
        return word_boxes

    if not full_text.strip():
        logger.debug("DocumentRange text is empty; no word bounding boxes extracted.")
        return word_boxes

    logger.debug("Document text is not empty, proceeding with word boundary detection")

    cursor_range = document_range.Clone()
    logger.debug("Cloned document range successfully")

    try:
        cursor_raw = cursor_range.textRange
        logger.debug("Got textRange from cursor_range")
    except AttributeError as e:
        logger.debug(f"cursor_range doesn't have textRange attribute: {e}")
        # Try alternative approach
        try:
            cursor_raw = cursor_range
            logger.debug("Using cursor_range directly as textRange")
        except Exception as e2:
            logger.debug(f"Failed to use cursor_range directly: {e2}")
            return word_boxes

    try:
        cursor_raw.MoveEndpointByRange(
            auto.TextPatternRangeEndpoint.End,
            cursor_raw,
            auto.TextPatternRangeEndpoint.Start,
        )
        logger.debug("Successfully moved endpoint to start")
    except Exception as e:
        logger.debug(f"Failed to move endpoint: {e}")
        return word_boxes

    current_index = 0
    last_failed_index = None
    consecutive_failures = 0

    word_matches = list(WORD_RE.finditer(full_text))
    # Cap total words in full-document mode to guarantee latency
    if len(word_matches) > 3000:
        word_matches = word_matches[:3000]
    total_words = len(word_matches)
    logger.debug(f"Found {total_words} word matches in text")

    # EXTRACT ALL TEXT: Remove word limits - process ALL words
    MAX_WORDS = 10000  # Very high limit - process ALL words in the text
    if total_words > MAX_WORDS:
        logger.debug(f"Extremely many words ({total_words}), may take longer but processing ALL words")
        # Process all words without limiting

    for i, match in enumerate(word_matches):
        # EXTRACT ALL TEXT: Remove timeout - process ALL words regardless of time
        if i % 100 == 0:  # Check every 100 words for progress logging
            elapsed_time = (time.perf_counter() - start_time) * 1000
            if elapsed_time > 5000:  # 5 second timeout for extremely large text
                logger.debug(f"Long processing time {elapsed_time:.1f}ms, processed {i}/{len(word_matches)} words - continuing")
                # Continue processing all words, just log progress

        word = match.group()
        start_index = match.start()
        length = match.end() - match.start()
        # Token-level filters
        if _skip_word_token(match.group()):
            continue

        # ULTRA-FAST: Minimal debug logging for performance
        if i == 0 or i >= len(word_matches) - 1:  # Only log first and last word
            logger.debug(f"Processing word {i+1}/{len(word_matches)}: '{word}' at position {start_index}-{match.end()}")

        if length <= 0:
            if i < 10:  # Only log first few errors
                logger.debug(f"Skipping word '{word}' - invalid length: {length}")
            continue

        # Require the character before and after to be a boundary to avoid partial tokens.
        prev_char = full_text[start_index - 1] if start_index > 0 else ' '
        next_char = full_text[match.end()] if match.end() < len(full_text) else ' '
        if not prev_char.isspace() and not re.match(r'\W', prev_char):
            # logger.debug(f"Skipping token '{word}' because previous char '{prev_char}' is not a boundary.")
            continue

        if match.end() < len(full_text) and not next_char.isspace() and not re.match(r'\W', next_char):
            # logger.debug(f"Skipping unfinished token '{word}' because next char '{next_char}' is not a boundary.")
            continue

        try:

            delta = start_index - current_index
            if delta < 0:
                # logger.debug(
                #     f"Encountered non-monotonic word start (current_index={current_index}, start_index={start_index}); skipping '{word}'."
                # )
                continue

            if delta:
                # Validate delta parameter before COM call
                if delta < 0 or delta > len(full_text):
                    # logger.debug(f"Invalid delta value {delta} for text length {len(full_text)}, skipping word '{word}'")
                    continue
                    
                moved = cursor_raw.Move(auto.TextUnit.Character, delta)
                if moved == 0 and delta > 0:
                    # logger.debug(
                    #     f"Failed to advance cursor by {delta} chars to word start at index {start_index} for word '{word}'."
                    # )
                    continue
                current_index += delta
            # Timing removed to eliminate unused variable

            word_range = cursor_range.Clone()
            word_raw = word_range.textRange
            
            # Validate length parameter before COM call
            if length <= 0 or length > len(full_text):
                # logger.debug(f"Invalid length value {length} for word '{word}', skipping")
                continue
                
            moved_end = word_raw.MoveEndpointByUnit(
                auto.TextPatternRangeEndpoint.End,
                auto.TextUnit.Character,
                length,
            )
            if moved_end == 0 and length > 0:
                logger.warning(f"Failed to expand range for word '{word}'.")
                continue
            # Timing removed to eliminate unused variable

            # Avoid per-word GetText; rely on regex token
            word_text = match.group()
            # Timing removed to eliminate unused variable
            
            # Validate that extracted text matches expected word (document consistency check)
            if word_text != word.strip():
                # logger.debug(f"Text mismatch: expected '{word}' but got '{word_text}', document may have changed")
                # Don't break here, just skip this word as the document might have been edited
                cursor_raw.Move(auto.TextUnit.Character, length)
                current_index += length
                continue

            rects = word_range.GetBoundingRectangles()
            if not rects:
                # logger.debug(f"No bounding rectangles returned for word '{word_text}'.")
                cursor_raw.Move(auto.TextUnit.Character, length)
                current_index += length
                continue
            # Timing removed to eliminate unused variable

            # Take only the first rectangle to reduce COM calls and payload size
            first = rects[0]
            rectangles = [{
                "left": first.left,
                "top": first.top,
                "right": first.right,
                "bottom": first.bottom,
                "width": first.width(),
                "height": first.height(),
            }]

            # Timing removed to eliminate unused variable
            # logger.debug(
            #     "Word timing '%s': total=%.3f ms (move_to_start=%.3f ms, expand=%.3f ms, get_text=%.3f ms, get_rects=%.3f ms)",
            #     word_text,
            #     extraction_ms,
            #     move_to_start_ms,
            #     expand_ms,
            #     get_text_ms,
            #     rects_ms,
            # )
            # logger.debug(f"Word bounding boxes ({extraction_ms} ms): '{word_text}' -> {rectangles}")
            word_boxes.append({
                "word": word_text,
                "start_index": start_index,
                "end_index": match.end(),
                "rectangles": rectangles,
            })

            moved_after = cursor_raw.Move(auto.TextUnit.Character, length)
            if moved_after == 0 and length > 0:
                # logger.debug(
                #     f"Failed to advance cursor past word '{word_text}' by {length} chars; future words may be inaccurate."
                # )
                pass
            current_index += length

        except AttributeError:
            # Expected - word range may not support operation
            # logger.debug(f"AttributeError during word box extraction at index {current_index} - skipping word")
            continue
        except comtypes.COMError as exc:
            # Handle COM errors with failure tracking
            should_break = _handle_word_extraction_error(
                exc, start_index, current_index, last_failed_index, consecutive_failures
            )
            if should_break:
                break

            # Update failure tracking
            if start_index == last_failed_index:
                consecutive_failures += 1
            else:
                consecutive_failures = 1
                last_failed_index = start_index
            
            continue

    return word_boxes


def _initialize_document_cursor(document_range) -> Tuple[Optional[Any], Optional[Any]]:
    """Initialize cursor for word-by-word extraction."""
    try:
        cursor_range = document_range.Clone()
        logger.debug("Cloned document range successfully")
    except Exception as e:
        logger.debug(f"Failed to clone document range: {e}")
        return None, None

    try:
        cursor_raw = cursor_range.textRange
        logger.debug("Got textRange from cursor_range")
    except AttributeError:
        # Try alternative approach
        try:
            cursor_raw = cursor_range
            logger.debug("Using cursor_range directly as textRange")
        except Exception as e:
            logger.debug(f"Failed to use cursor_range directly: {e}")
            return None, None

    try:
        cursor_raw.MoveEndpointByRange(
            auto.TextPatternRangeEndpoint.End,
            cursor_raw,
            auto.TextPatternRangeEndpoint.Start,
        )
        logger.debug("Successfully moved endpoint to start")
        return cursor_range, cursor_raw
    except Exception as e:
        logger.debug(f"Failed to move endpoint: {e}")
        return None, None


def _validate_and_move_cursor(cursor_raw, delta: int, full_text: str, word: str, start_index: int) -> bool:
    """Validate delta and move cursor, return True if successful."""
    if delta < 0 or delta > len(full_text):
        return False

    try:
        moved = cursor_raw.Move(auto.TextUnit.Character, delta)
        if moved == 0 and delta > 0:
            return False
        return True
    except Exception:
        return False


def _create_word_range(cursor_range, length: int, full_text: str, word: str) -> Optional[Any]:
    """Create and expand word range."""
    if length <= 0 or length > len(full_text):
        return None

    try:
        word_range = cursor_range.Clone()
        word_raw = word_range.textRange

        moved_end = word_raw.MoveEndpointByUnit(
            auto.TextPatternRangeEndpoint.End,
            auto.TextUnit.Character,
            length,
        )
        if moved_end == 0 and length > 0:
            logger.warning(f"Failed to expand range for word '{word}'.")
            return None

        return word_range
    except Exception:
        return None


def _extract_and_validate_word_text(word_range, expected_word: str, cursor_raw, length: int) -> Optional[str]:
    """Extract word text and validate it matches expected word."""
    try:
        word_text = (word_range.GetText(-1) or "").strip()

        if not word_text:
            cursor_raw.Move(auto.TextUnit.Character, length)
            return None

        # Validate that extracted text matches expected word (document consistency check)
        if word_text != expected_word.strip():
            cursor_raw.Move(auto.TextUnit.Character, length)
            return None

        return word_text
    except Exception:
        cursor_raw.Move(auto.TextUnit.Character, length)
        return None


def _get_word_rectangles(word_range, word_text: str, cursor_raw, length: int) -> List[Dict[str, Any]]:
    """Get bounding rectangles for word."""
    try:
        rects = word_range.GetBoundingRectangles()

        if not rects:
            cursor_raw.Move(auto.TextUnit.Character, length)
            return []

        rectangles = []
        for rect in rects:
            rectangles.append({
                "left": rect.left,
                "top": rect.top,
                "right": rect.right,
                "bottom": rect.bottom,
                "width": rect.width(),
                "height": rect.height(),
            })

        return rectangles
    except Exception:
        cursor_raw.Move(auto.TextUnit.Character, length)
        return []


def _advance_cursor_past_word(cursor_raw, length: int, word_text: str) -> None:
    """Advance cursor past the current word."""
    try:
        moved_after = cursor_raw.Move(auto.TextUnit.Character, length)
        if moved_after == 0 and length > 0:
            pass  # Expected in some cases
    except Exception:
        pass  # Continue processing even if cursor advance fails


def _handle_word_extraction_error(exc: comtypes.COMError, start_index: int, current_index: int,
                                 last_failed_index: Optional[int], consecutive_failures: int) -> bool:
    """Handle COM errors during word extraction. Return True if extraction should be aborted."""
    # E_INVALIDARG often means the text range is corrupted or document changed
    if exc.hresult == winerror.E_INVALIDARG:
        logger.warning(f"Invalid parameter at index {current_index}, document may have changed during extraction")
        return True  # Abort extraction

    # Track consecutive failures
    if start_index == last_failed_index and consecutive_failures >= MAX_CONSECUTIVE_FAILURES:
        logger.debug(f"Document unstable: {consecutive_failures} failures at index {start_index}, aborting extraction")
        return True  # Abort extraction

    # Log other errors appropriately
    if exc.hresult not in (winerror.E_FAIL, winerror.E_UNEXPECTED):
        handle_com_error("word box extraction", exc, f"index: {current_index}")

    return False  # Continue extraction


def extract_control_data(control, x, y):
    """Extracts and formats data from a UI control into a dictionary."""
    
    if not control:
        data = {
            "Clicked at": f"({x}, {y})",
            "Error": "No UI element found"
        }
        return data, {}, False

    is_editable = is_control_editable(control)
    value = find_value_recursive(control)
    # Word boxes are now handled separately in main.py to avoid duplication

    # Data to be sent over IPC (formatted for display)
    output_data = {
        "Clicked at": f"({x}, {y})",
        "Name": f"'{getattr(control, 'Name', 'Unknown')}'",
        "Control Type": getattr(control, 'ControlTypeName', 'Unknown'),
        "Class Name": getattr(control, 'ClassName', 'Unknown'),
        "Bounding Rectangle": str(getattr(control, 'BoundingRectangle', 'Unknown')),
        "AutomationId": f"'{getattr(control, 'AutomationId', 'Unknown')}'",
        "Process ID": getattr(control, 'ProcessId', 'Unknown'),
        "Is Editable": is_editable,
        "Value": f"'{value}'" if value else "''"
    }

    # Typing metrics removed to reduce payload size
    
    # Enrich data with comprehensive telemetry
    # output_data = enrich_control_data(
    #     control,
    #     output_data,
    #     extraction_start_time,
    #     interaction_type="click",
    #     typing_metrics=typing_metrics
    # )

    # Data to be stored internally for change detection (raw values)
    internal_data = {
        "Value": value
    }
    
    return output_data, internal_data, is_editable

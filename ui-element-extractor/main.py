"""
UI Element Extractor - Main Entry Point

This module coordinates all the other modules to provide UI element extraction
and text selection detection functionality with optimized performance.
"""

import threading
import queue
import time
import functools
import winerror
import comtypes
import re as _re
from typing import Dict, Any, Optional, Tuple
from dataclasses import dataclass, field
from pynput import mouse, keyboard

# Import all the modules
from config import (WORD_UPDATE_DELAY, REFLOW_UPDATE_DELAY,
                    STOP_TYPING_DELAY, MAX_CACHE_SIZE, ERROR_RATE_LIMIT)
from logger_setup import get_logger
from com_utils import com_context
from ipc_server import ipc_server
from control_utils import get_target_control, is_control_editable, get_focused_editable_control, get_focused_control, get_editability_diagnostics, try_focus_control, infer_element_type
from text_extraction import find_value_recursive, extract_word_bounding_boxes, extract_control_data
from typing import List
from text_selection import find_control_with_selection
from enriched_extraction import enrich_payload
from event_handlers import create_mouse_click_handler, create_keyboard_press_handler, create_keyboard_release_handler

logger = get_logger(__name__)

# Precompiled regex for non-whitespace word matching (hot path)
WORD_RE = _re.compile(r'\S+')

def _summarize_control(ctrl) -> Optional[Dict[str, Any]]:
    """Create a compact summary of a UIA control for payload."""
    if not ctrl:
        return None
    try:
        from control_utils import detect_contenteditable_web_control
        editable = bool(is_control_editable(ctrl) or detect_contenteditable_web_control(ctrl))
        return {
            "type": getattr(ctrl, 'ControlTypeName', 'Unknown'),
            "name": getattr(ctrl, 'Name', '') or '',
            "automation_id": getattr(ctrl, 'AutomationId', '') or '',
            "class_name": getattr(ctrl, 'ClassName', '') or '',
            "process_id": getattr(ctrl, 'ProcessId', 0) or 0,
            "editable": editable,
        }
    except Exception:
        return None

# ============================================================================
# CENTRALIZED STATE MANAGEMENT
# ============================================================================

@dataclass
class ControlState:
    """Centralized state for active control management."""
    control: Any = None
    data: Dict[str, Any] = field(default_factory=dict)
    last_text: str = ""
    last_extraction_time: float = 0.0

@dataclass
class SpamPrevention:
    """Centralized spam prevention state."""
    last_click_control_id: Optional[int] = None
    last_click_pos: Tuple[int, int] = (0, 0)
    last_selection_text: str = ""
    last_error_time: float = 0.0
    error_count: int = 0

@dataclass
class SessionState:
    """Global session state management."""
    start_time: float = field(default_factory=time.time)
    total_events: int = 0
    high_activity_threshold: int = 50
    latest_event: Optional[Dict] = None
    last_updated: Optional[float] = None

# Global state instances
control_state = ControlState()
spam_prevention = SpamPrevention()
session_state = SessionState()

# Thread synchronization
click_queue = queue.Queue()
active_control_lock = threading.Lock()
payload_lock = threading.Lock()
element_cache_lock = threading.Lock()
word_update_lock = threading.Lock()
stop_typing_lock = threading.Lock()

# FORCE-STOP: Global cancellation system
extraction_cancellation_lock = threading.Lock()
current_extraction_id = None
cancelled_extractions = set()

# Caches and timers
element_reference_cache = {}
word_update_timer = None
word_update_trailing_timer = None
stop_typing_timer = None
last_typing_text = None

# IPC debounce state
last_ipc_send_time = 0.0
IPC_MIN_INTERVAL_SECONDS = 0.15  # Debounce interval
IMMEDIATE_EVENTS = {"mouse_click", "mouse_double_click", "keyboard_selection", "keyboard_ctrl_a", "typing_update"}


# ============================================================================
# FORCE-STOP UTILITIES
# ============================================================================

def start_new_extraction() -> str:
    """Start a new extraction and cancel any ongoing ones."""
    import uuid
    extraction_id = str(uuid.uuid4())[:8]  # Short ID for logging

    with extraction_cancellation_lock:
        global current_extraction_id

        # Cancel previous extraction if exists
        if current_extraction_id:
            cancelled_extractions.add(current_extraction_id)
            logger.debug(f"🛑 FORCE-STOP: Cancelled extraction {current_extraction_id}")

        # Start new extraction
        current_extraction_id = extraction_id
        logger.debug(f"🚀 FORCE-STOP: Started new extraction {extraction_id}")

    return extraction_id

def is_extraction_cancelled(extraction_id: str) -> bool:
    """Check if an extraction has been cancelled."""
    with extraction_cancellation_lock:
        is_cancelled = extraction_id in cancelled_extractions
        if is_cancelled:
            logger.debug(f"⚠️ FORCE-STOP: Extraction {extraction_id} is cancelled")
        return is_cancelled

def cleanup_extraction(extraction_id: str):
    """Clean up a completed extraction."""
    with extraction_cancellation_lock:
        global current_extraction_id
        if current_extraction_id == extraction_id:
            current_extraction_id = None
        cancelled_extractions.discard(extraction_id)
        logger.debug(f"✅ FORCE-STOP: Cleaned up extraction {extraction_id}")

# ============================================================================
# PERFORMANCE UTILITIES
# ============================================================================

def performance_guard(threshold_ms=50):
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
                    logger.warning("🐌 %s took %.2fms (threshold: %sms)", func.__name__, duration, threshold_ms)
                else:
                    logger.debug("⚡ %s completed in %.2fms", func.__name__, duration)
        return wrapper
    return decorator

class ErrorRateLimiter:
    """Rate limiter for error logging to prevent spam."""

    def __init__(self, limit: int = ERROR_RATE_LIMIT, window: float = 1.0):
        self.limit = limit
        self.window = window
        self.reset_time()

    def reset_time(self):
        spam_prevention.last_error_time = time.time()
        spam_prevention.error_count = 0

    def should_log(self) -> bool:
        current_time = time.time()
        if current_time - spam_prevention.last_error_time > self.window:
            self.reset_time()

        if spam_prevention.error_count < self.limit:
            spam_prevention.error_count += 1
            return True
        elif spam_prevention.error_count == self.limit:
            logger.error("Error rate limit reached, suppressing further errors")
            spam_prevention.error_count += 1
            return False
        return False

error_limiter = ErrorRateLimiter()

# ============================================================================
# UNIFIED PAYLOAD BUILDER
# ============================================================================

class PayloadBuilder:
    """Centralized payload building with caching and optimization."""

    def __init__(self):
        self._session_info_cache = None
        self._system_info_cache = None
        self._cache_time = 0
        self._cache_ttl = 60  # Cache for 60 seconds

    def _get_cached_metadata(self) -> Tuple[Dict, Dict]:
        """Get cached session and system info with TTL."""
        current_time = time.time()
        if (self._session_info_cache is None or
            current_time - self._cache_time > self._cache_ttl):

            from enriched_extraction import get_session_metadata, get_system_info
            self._session_info_cache = get_session_metadata()
            self._system_info_cache = get_system_info()
            self._cache_time = current_time

        return self._session_info_cache, self._system_info_cache

    def build_base_payload(self, control, detection_context: str, text_value: str = "") -> Dict[str, Any]:
        """Build base payload structure with cached metadata."""
        element_id = cache_element(control) if control else None
        session_info, system_info = self._get_cached_metadata()

        return {
            "event": {
                "type": detection_context,
                "timestamp": time.time(),
                "element_id": element_id
            },
            "content": {
                "text": text_value
            },
            "metadata": {
                "session": {
                    "id": session_info["session_id"],
                    "start_time": session_info["session_start_time"],
                    "uptime_seconds": session_info["session_uptime_seconds"]
                },
                "system": {
                    "os": f"{system_info['os']} {system_info['os_version']}",
                    "python": system_info["python_version"].split()[0],
                    "dpi_scale": system_info["dpi_scale_factor"]
                }
            }
        }

    def enrich_payload(self, payload: Dict, control, raw_data: Dict,
                      extraction_type: str, detection_context: str,
                      extraction_start_time: float, x: Optional[int] = None,
                      y: Optional[int] = None) -> Dict[str, Any]:
        """Add enrichment data to payload with optimized processing."""
        if detection_context == "typing":
            # Minimal enrichment for typing events – do not force editable=true
            try:
                from control_utils import is_control_editable
                is_editable = bool(is_control_editable(control)) if control else False
            except Exception:
                is_editable = False
            payload.setdefault("ui", {})["control"] = {"editable": is_editable}
            payload.setdefault("metadata", {}).setdefault("performance", {})["extraction_time_ms"] = 0
            return payload

        # Full enrichment for interactive events
        enriched_data = enrich_payload(
            control, raw_data, extraction_type=extraction_type,
            extraction_start_time=extraction_start_time,
            interaction_type=detection_context
        )

        # Efficient payload merging
        restructured = self._restructure_enriched_data(enriched_data, x, y)
        self._merge_payload_sections(payload, restructured, "content")
        self._merge_payload_sections(payload, restructured, "metadata")

        # Move UI data into event object
        if "ui" in restructured:
            payload["event"]["ui"] = restructured["ui"]

        # Add remaining keys
        for key in restructured:
            if key not in {"content", "metadata", "ui"}:
                payload[key] = restructured[key]

        return payload


    def add_word_boxes(self, payload: Dict, control, detection_context: str) -> None:
        """Add word bounding boxes with filtering and caching."""
        logger.debug(f"add_word_boxes called: detection_context='{detection_context}', control={control is not None}")

        if detection_context in ["typing"]:
            logger.debug("Skipping word boxes for typing event")
            return

        if not control:
            logger.debug("Skipping word boxes - no control provided")
            return

        # ULTRA-FAST: Smart size limits for optimal performance
        content_text = payload.get("content", {}).get("text", "")

        # Skip completely empty text
        if len(content_text) < 1:
            logger.debug("Skipping word box extraction for empty text")
            return

        # ULTRA-FAST: Skip very small text (not worth the overhead)
        if len(content_text) < 5:
            logger.debug("Skipping word box extraction for tiny text (%d chars)", len(content_text))
            return

        # SMART: Handle extremely large text with proper limits
        if len(content_text) > 50000:  # 50KB limit - beyond this is too much
            logger.debug("Skipping word box extraction for extremely large text (%d chars)", len(content_text))
            return

        logger.debug(f"Extracting word boxes for text ({len(content_text)} chars) using TextPattern API")

        try:
            logger.info("🔍 ATTEMPTING TextPattern word box extraction for %s with %d chars", detection_context, len(content_text))

            # Use proper TextPattern API extraction which gets real bounding rectangles
            word_boxes = extract_word_bounding_boxes(control, bypass_cooldown=True)

            logger.info("✅ Word box extraction result: %d boxes", (len(word_boxes) if word_boxes else 0))

            if word_boxes:
                # Filter word boxes to match content text
                filtered_boxes = filter_word_boxes_for_content(word_boxes, content_text)
                logger.info(f"🔧 Filtered {len(word_boxes)} word boxes to {len(filtered_boxes)} matching content text")

                if filtered_boxes:
                    payload.setdefault("content", {})["word_boxes"] = filtered_boxes
                    logger.info(f"📦 SUCCESS: Added {len(filtered_boxes)} word_boxes to content section")
                else:
                    logger.debug("No word boxes matched content text after filtering")
            else:
                logger.debug("No word_boxes returned for %s", detection_context)
        except Exception as e:
            if error_limiter.should_log():
                logger.error(f"Failed to extract word boxes: {e}")

    def _restructure_enriched_data(self, enriched_data: Dict, x: Optional[int] = None,
                                  y: Optional[int] = None) -> Dict:
        """Restructure enriched data into professional payload format."""
        restructured = {}

        # Content section
        if "detected_language" in enriched_data:
            restructured.setdefault("content", {})["language"] = enriched_data["detected_language"]

        if "text_statistics" in enriched_data:
            stats = enriched_data["text_statistics"]
            restructured.setdefault("content", {})["statistics"] = {
                "characters": stats.get("character_count", 0),
                "words": stats.get("word_count", 0),
                "lines": stats.get("line_count", 1),
                "whitespace": stats.get("whitespace_count", 0),
                "alphanumeric": stats.get("alphanumeric_count", 0)
            }

        # UI section
        ui_data = self._build_ui_data(enriched_data, x, y)
        if ui_data:
            restructured["ui"] = ui_data

        # Performance metrics
        if "performance_metrics" in enriched_data:
            perf = enriched_data["performance_metrics"]
            restructured.setdefault("metadata", {})["performance"] = {
                "extraction_time_ms": perf.get("total_duration_ms", 0),
                "extraction_strategy": enriched_data.get("extraction_strategy", "Unknown")
            }

        # Application info
        if "application_info" in enriched_data:
            app = enriched_data["application_info"]
            app_name = app.get("executable_name", "")
            app_version = app.get("executable_version", "")

            system_info = restructured.setdefault("metadata", {}).setdefault("system", {})
            if app_name and app_version:
                system_info["application"] = f"{app_name} v{app_version}"
            elif app_name:
                system_info["application"] = app_name

        return restructured

    def _build_ui_data(self, enriched_data: Dict, x: Optional[int], y: Optional[int]) -> Dict:
        """Build UI data section efficiently."""
        ui_data = {}

        # Control information
        # Prefer canonical keys; fall back to selection keys or direct control attributes
        try:
            ctrl_type = (enriched_data.get("Control Type") or
                         enriched_data.get("control_type") or
                         getattr(enriched_data.get("__control__", None), 'ControlTypeName', None))
        except Exception:
            ctrl_type = None

        control_name = (enriched_data.get("Name") or
                        enriched_data.get("control_name") or
                        "")
        if isinstance(control_name, str):
            control_name = control_name.strip("'")

        automation_id = (enriched_data.get("AutomationId") or
                         enriched_data.get("automation_id") or
                         "")
        if isinstance(automation_id, str):
            automation_id = automation_id.strip("'")

        class_name = (enriched_data.get("Class Name") or
                      enriched_data.get("class_name") or
                      "")

        process_id = (enriched_data.get("Process ID") or
                      enriched_data.get("process_id") or
                      0)

        # Determine editability: enforce final proof using the actual control object if available
        editable_flag = False
        try:
            from control_utils import is_control_editable, detect_contenteditable_web_control
            ctrl_obj = enriched_data.get("__control__")
            if ctrl_obj is not None:
                editable_flag = bool(is_control_editable(ctrl_obj) or detect_contenteditable_web_control(ctrl_obj))
            else:
                # Fallback to explicit flags if control object missing
                explicit = enriched_data.get("Is Editable")
                if explicit is not None:
                    editable_flag = bool(explicit)
                elif "control_state" in enriched_data:
                    editable_flag = not enriched_data["control_state"].get("is_readonly", False)
        except Exception:
            pass

        control_info = {
            "type": ctrl_type or "Unknown",
            "name": control_name,
            "automation_id": automation_id,
            "class_name": class_name,
            "process_id": process_id,
            "editable": bool(editable_flag)
        }

        if "control_state" in enriched_data:
            state = enriched_data["control_state"]
            control_info.update({
                "readonly": state.get("is_readonly", False),
                "enabled": state.get("is_enabled", True),
                "focused": state.get("has_keyboard_focus", False)
            })

        # Final safeguard: recompute editable from control object using diagnostics + web detection
        try:
            ctrl_obj = enriched_data.get("__control__")
            if ctrl_obj is not None:
                from control_utils import detect_contenteditable_web_control
                diag = get_editability_diagnostics(ctrl_obj)
                web_editable = detect_contenteditable_web_control(ctrl_obj)
                control_info["editable"] = bool(diag.get("editable", False) or web_editable)
                # Optional: include reason to aid debugging in payloads
                if web_editable and not diag.get("editable", False):
                    control_info["editable_reason"] = "web_editor_detected"
                else:
                    control_info["editable_reason"] = diag.get("proof", "no_proof")
                # Add semantic element type
                control_info["element_type"] = infer_element_type(ctrl_obj)
        except Exception:
            pass

        ui_data["control"] = control_info

        # Position information
        position_info = self._build_position_info(enriched_data, x, y)
        if position_info:
            ui_data["position"] = position_info

        # Nearby controls (lightweight context)
        try:
            ctrl_obj = enriched_data.get("__control__")
            if ctrl_obj is not None:
                def summarize(c):
                    try:
                        return {
                            "type": getattr(c, 'ControlTypeName', ''),
                            "name": str(getattr(c, 'Name', '') or ''),
                            "automation_id": str(getattr(c, 'AutomationId', '') or ''),
                            "class_name": str(getattr(c, 'ClassName', '') or ''),
                            "process_id": int(getattr(c, 'ProcessId', 0) or 0)
                        }
                    except Exception:
                        return None
                nearby = []
                # parent
                try:
                    parent = ctrl_obj.GetParentControl()
                    if parent:
                        s = summarize(parent)
                        if s:
                            nearby.append({"relation": "parent", **s})
                except Exception:
                    pass
                # children (first 5)
                try:
                    for i, child in enumerate(ctrl_obj.GetChildren() or []):
                        if i >= 5:
                            break
                        s = summarize(child)
                        if s:
                            nearby.append({"relation": "child", **s})
                except Exception:
                    pass
                if nearby:
                    ui_data["nearby_controls"] = nearby
        except Exception:
            pass

        # Focused control summary (even if different from target control)
        try:
            focused_ctrl = get_focused_control()
            if focused_ctrl is not None and (focused_ctrl is not enriched_data.get("__control__")):
                focused_summary = _summarize_control(focused_ctrl)
                if focused_summary:
                    ui_data["focused_control"] = focused_summary
        except Exception:
            pass

        # Text formatting
        if "text_formatting" in enriched_data:
            fmt = enriched_data["text_formatting"]
            ui_data["formatting"] = {
                "font_family": fmt.get("font_family"),
                "font_size": fmt.get("font_size"),
                "font_color": fmt.get("font_color"),
                "background_color": fmt.get("background_color"),
                "bold": fmt.get("is_bold", False)
            }

        # Selection information
        if "selection_method" in enriched_data:
            selection_info = {"method": enriched_data["selection_method"]}
            if "rectangles" in enriched_data:
                selection_info["rectangles"] = enriched_data["rectangles"]
            if "caret" in enriched_data:
                selection_info["caret"] = enriched_data["caret"]
            ui_data["selection"] = selection_info

        return ui_data

    def _build_position_info(self, enriched_data: Dict, x: Optional[int], y: Optional[int]) -> Dict:
        """Build position information from enriched data."""
        position_info = {}

        # Click position
        if x is not None and y is not None:
            position_info["click"] = f"({x}, {y})"
        elif "Clicked at" in enriched_data:
            position_info["click"] = enriched_data["Clicked at"]

        # Viewport
        if "viewport" in enriched_data:
            vp = enriched_data["viewport"]
            position_info["viewport"] = {
                "left": vp.get("left", 0),
                "top": vp.get("top", 0),
                "width": vp.get("width", 0),
                "height": vp.get("height", 0)
            }

        # Bounding rectangle
        if "Bounding Rectangle" in enriched_data:
            rect_str = enriched_data["Bounding Rectangle"]
            try:
                import re
                coords_match = re.search(r'\((\d+),(\d+),(\d+),(\d+)\)', rect_str)
                dims_match = re.search(r'\[(\d+)x(\d+)\]', rect_str)
                if coords_match and dims_match:
                    left, top, right, bottom = map(int, coords_match.groups())
                    width, height = map(int, dims_match.groups())
                    position_info["bounding_box"] = {
                        "left": left, "top": top, "width": width, "height": height
                    }
                else:
                    # Fallback parser: extract first four integers and derive width/height
                    nums = re.findall(r'-?\d+', rect_str)
                    if len(nums) >= 4:
                        left, top, right, bottom = map(int, nums[:4])
                        width = max(0, right - left)
                        height = max(0, bottom - top)
                        position_info["bounding_box"] = {
                            "left": left, "top": top, "width": width, "height": height
                        }
            except Exception:
                pass

        # Viewport fallback if bounding_box not available
        if "bounding_box" not in position_info and "viewport" in enriched_data:
            vp = enriched_data["viewport"]
            left = vp.get("left")
            top = vp.get("top")
            width = vp.get("width")
            height = vp.get("height")
            if None not in (left, top, width, height):
                position_info["bounding_box"] = {
                    "left": left,
                    "top": top,
                    "width": width,
                    "height": height
                }

        return position_info

    def _merge_payload_sections(self, original: Dict, updates: Dict, section: str) -> None:
        """Merge payload sections preserving existing keys."""
        if section in updates:
            combined = dict(original.get(section, {}))
            combined.update(updates[section])
            original[section] = combined

# Global payload builder instance
payload_builder = PayloadBuilder()


# ============================================================================
# CACHE MANAGEMENT
# ============================================================================

def cache_element(control) -> Optional[int]:
    """Cache an element and return its reference ID with optimized memory management."""
    if not control:
        return None

    element_id = id(control)
    with element_cache_lock:
        # Optimized cache cleanup: remove oldest 20% when limit reached
        if len(element_reference_cache) >= MAX_CACHE_SIZE:
            cleanup_count = MAX_CACHE_SIZE // 5
            keys_to_remove = list(element_reference_cache.keys())[:cleanup_count]
            for key in keys_to_remove:
                element_reference_cache.pop(key, None)
            logger.debug(f"Cache cleanup: Removed {cleanup_count} old entries")

        element_reference_cache[element_id] = control
    return element_id

# ============================================================================
# TYPING DETECTION
# ============================================================================

def handle_stop_typing():
    """Optimized stop typing handler with reduced COM calls."""
    global last_typing_text

    with active_control_lock:
        if not control_state.control or not control_state.data:
            return

        try:
            # Use cached value to avoid expensive COM calls
            current_value = control_state.data.get("Value", "")

            # Only process if text changed and is not empty
            if current_value and current_value.strip() and current_value != last_typing_text:
                payload = extract_payload(
                    control_state.control,
                    prefer_selection=True,
                    detection_context="typing_stop"
                )

                if payload is None:
                    return

                extracted_text = payload.get("content", {}).get("text", "").strip()
                if extracted_text:
                    # Ensure word bounding boxes are present
                    content_section = payload.setdefault("content", {})
                    if not content_section.get("word_boxes"):
                        cached_boxes = control_state.data.get("Word Bounding Boxes") or []
                        if not cached_boxes:
                            try:
                                cached_boxes = extract_word_bounding_boxes(control_state.control)
                                control_state.data["Word Bounding Boxes"] = cached_boxes
                            except Exception as word_exc:
                                logger.debug(f"Failed to extract word boxes on typing stop: {word_exc}")
                                cached_boxes = []
                        if cached_boxes:
                            content_section["word_boxes"] = cached_boxes

                    update_global_payload("typing_update", payload)
                    last_typing_text = current_value

        except Exception as e:
            if error_limiter.should_log():
                logger.error(f"Error in stop typing handler: {e}")


def schedule_stop_typing_check():
    """Schedule a stop typing check with optimized timer management."""
    global stop_typing_timer

    with stop_typing_lock:
        # Always reset timer so we only fire after the last keystroke
        if stop_typing_timer:
            try:
                stop_typing_timer.cancel()
            except Exception:
                pass
        stop_typing_timer = threading.Timer(STOP_TYPING_DELAY, handle_stop_typing)
        stop_typing_timer.daemon = True
        stop_typing_timer.start()

def cancel_stop_typing_check():
    """Cancel the stop typing timer."""
    global stop_typing_timer

    with stop_typing_lock:
        if stop_typing_timer:
            stop_typing_timer.cancel()
            stop_typing_timer = None

# ============================================================================
# SELECTIVE WORD BOX EXTRACTION
# ============================================================================

def extract_word_boxes_for_selection(control, selected_text: str, bypass_cooldown: bool = False) -> List[Dict[str, Any]]:
    """Extract word bounding boxes specifically for the selected text only."""
    if not control or not selected_text:
        return []

    logger.debug("extract_word_boxes_for_selection: Extracting for text: '%s'", selected_text[:50] + '...')

    try:
        from text_selection import find_control_with_selection

        # Get the current selection data which should contain rectangles
        selection_data, selection_control = find_control_with_selection()

        if not selection_data or not selection_data.get('text'):
            logger.debug("extract_word_boxes_for_selection: No selection data found")
            return []

        selection_text = selection_data.get('text', '').strip()

        # Check if the selection text matches our content text
        if selection_text != selected_text.strip():
            logger.debug("extract_word_boxes_for_selection: Selection text mismatch")
            logger.debug("  Selection: '%s'", selection_text[:50] + '...')
            logger.debug("  Content: '%s'", selected_text[:50] + '...')
            return []

        # Get selection rectangles
        selection_rectangles = selection_data.get('rectangles', [])
        if not selection_rectangles:
            logger.debug("extract_word_boxes_for_selection: No selection rectangles found")
            return []

        # Create word boxes by parsing the selected text and using selection rectangles
        word_matches = list(WORD_RE.finditer(selected_text))
        word_boxes = []

        logger.debug("extract_word_boxes_for_selection: Found %d words in selected text", len(word_matches))

        # Distribute selection rectangles across words proportionally
        total_text_length = len(selected_text)
        total_rectangles = len(selection_rectangles)

        for i, match in enumerate(word_matches):
            word = match.group()
            start_index = match.start()
            end_index = match.end()

            # Calculate which rectangles this word should get based on its position in the text
            word_rectangles = []
            if total_rectangles > 0 and total_text_length > 0:
                # Calculate the proportion of text this word represents
                word_start_ratio = start_index / total_text_length
                word_end_ratio = end_index / total_text_length

                # Map to rectangle indices
                start_rect_idx = int(word_start_ratio * total_rectangles)
                end_rect_idx = min(int(word_end_ratio * total_rectangles) + 1, total_rectangles)

                # Assign rectangles to this word
                word_rectangles = selection_rectangles[start_rect_idx:end_rect_idx]

                # If no rectangles assigned, give it the closest one
                if not word_rectangles and total_rectangles > 0:
                    closest_idx = min(start_rect_idx, total_rectangles - 1)
                    word_rectangles = [selection_rectangles[closest_idx]]

            word_box = {
                'word': word,
                'start_index': start_index,
                'end_index': end_index,
                'length': len(word),
                'rectangles': word_rectangles
            }
            word_boxes.append(word_box)

        logger.debug(f"extract_word_boxes_for_selection: Created {len(word_boxes)} word boxes for selection")
        return word_boxes

    except Exception as e:
        logger.debug(f"extract_word_boxes_for_selection: Error: {e}")
        return []

# ============================================================================
# WORD BOX FILTERING
# ============================================================================

def filter_word_boxes_for_content(word_boxes: list, content_text: str) -> list:
    """Filter and adjust word boxes to match the actual content text, removing duplicates."""
    if not word_boxes or not content_text:
        logger.debug("filter_word_boxes_for_content: Empty input")
        return []

    import re

    logger.debug(f"filter_word_boxes_for_content: Processing {len(word_boxes)} word boxes for content: '{content_text[:50]}...'")

    # Find words in the content text with their positions
    content_words = [
        {'word': match.group(), 'start': match.start(), 'end': match.end()}
        for match in re.finditer(r'\S+', content_text)
    ]

    logger.debug(f"filter_word_boxes_for_content: Found {len(content_words)} words in content")
    if content_words:
        logger.debug(f"filter_word_boxes_for_content: First content word: '{content_words[0]['word']}'")
        logger.debug(f"filter_word_boxes_for_content: Last content word: '{content_words[-1]['word']}'")

    # Log first few word boxes for debugging
    if word_boxes:
        logger.debug(f"filter_word_boxes_for_content: First word box: '{word_boxes[0].get('word', 'N/A')[:50]}...'")

    # Create filtered boxes with adjusted indices - only exact matches
    filtered_boxes = []
    used_word_boxes = set()  # Track used word boxes to avoid duplicates

    for i, content_word in enumerate(content_words):
        word_found = False
        # Find matching word box (avoid duplicates by tracking used boxes)
        for j, word_box in enumerate(word_boxes):
            if j in used_word_boxes:
                continue  # Skip already used word boxes

            box_word = word_box.get("word", "").strip()
            content_word_text = content_word['word'].strip()

            # Exact match (case sensitive for now)
            if box_word == content_word_text:
                adjusted_box = word_box.copy()
                adjusted_box["start_index"] = content_word['start']
                adjusted_box["end_index"] = content_word['end']
                adjusted_box["length"] = len(content_word_text)
                filtered_boxes.append(adjusted_box)
                used_word_boxes.add(j)
                word_found = True
                logger.debug(f"filter_word_boxes_for_content: Matched word '{content_word_text}' at position {content_word['start']}")
                break

        if not word_found:
            logger.debug(f"filter_word_boxes_for_content: No match found for content word '{content_word['word']}'")

    logger.debug(f"filter_word_boxes_for_content: Filtered to {len(filtered_boxes)} word boxes")
    return filtered_boxes

# ============================================================================
# PAYLOAD MANAGEMENT
# ============================================================================

def validate_word_boxes_content(payload_data: Dict[str, Any]):
    """
    Validate that the combined words from word_boxes match the content text.
    Reconstructs text using original whitespace from content text.
    """
    try:
        content = payload_data.get("content", {})
        content_text = content.get("text", "")
        word_boxes = content.get("word_boxes", [])
        
        if not word_boxes or not content_text:
            return
        
        # Sort word boxes by start_index to ensure proper order
        sorted_word_boxes = sorted(word_boxes, key=lambda x: x.get('start_index', 0))
        
        # Reconstruct text using original positions and whitespace
        reconstructed_text = ""
        last_end = 0
        
        for word_box in sorted_word_boxes:
            word = word_box.get("word", "")
            start_idx = word_box.get("start_index", 0)
            end_idx = word_box.get("end_index", start_idx + len(word))
            
            # Add any whitespace/characters between last word and this word
            if start_idx > last_end:
                whitespace = content_text[last_end:start_idx]
                reconstructed_text += whitespace
            
            # Add the word
            reconstructed_text += word
            last_end = end_idx
        
        # Add any remaining text after the last word
        if last_end < len(content_text):
            reconstructed_text += content_text[last_end:]
        
        # Compare reconstructed text with original content text
        if reconstructed_text != content_text:
            print("\n" + ('='*50))
            print("Word validation MISMATCH detected!")
            print('='*50)
            print("Content text: '%s' (length: %d)" % (content_text, len(content_text)))
            print("Reconstructed: '%s' (length: %d)" % (reconstructed_text, len(reconstructed_text)))
            print("Word count: %d" % (len(sorted_word_boxes)))
            
            # Show first few character differences
            print("\nFirst 20 character differences:")
            max_len = max(len(content_text), len(reconstructed_text))
            diff_count = 0
            for i in range(min(max_len, 100)):  # Limit to first 100 chars for readability
                content_char = content_text[i] if i < len(content_text) else '<END>'
                recon_char = reconstructed_text[i] if i < len(reconstructed_text) else '<END>'
                if content_char != recon_char:
                    match_status = "✗"
                    diff_count += 1
                    if diff_count <= 20:  # Show only first 20 differences
                        content_display = repr(content_char) if content_char in ['\n', '\r', '\t'] else "'%s'" % content_char
                        recon_display = repr(recon_char) if recon_char in ['\n', '\r', '\t'] else "'%s'" % recon_char
                        print("  Pos %3d: %s vs %s %s" % (i, content_display, recon_display, match_status))
            
            # Show word index issues
            print("\nWord index analysis:")
            for i, word_box in enumerate(sorted_word_boxes[:10]):  # Show first 10 words
                word = word_box.get("word", "")
                start_idx = word_box.get("start_index", "?")
                end_idx = word_box.get("end_index", "?")
                
                # Check if the word matches what's actually at that position in content
                if isinstance(start_idx, int) and isinstance(end_idx, int):
                    actual_text = content_text[start_idx:end_idx] if end_idx <= len(content_text) else "OUT_OF_BOUNDS"
                    match = "✓" if actual_text == word else "✗"
                    print("  Word %2d: '%s' at %s-%s -> actual: '%s' %s" % (i, word, start_idx, end_idx, actual_text, match))
                else:
                    print("  Word %2d: '%s' at %s-%s -> INVALID_INDICES" % (i, word, start_idx, end_idx))
            
            print(('='*50) + "\n")
        else:
            print("[VALIDATION] Word validation PASSED: %d words perfectly match content text" % (len(sorted_word_boxes)))
            
    except Exception as e:
        print("[VALIDATION ERROR] Error during word validation: %s" % (e))

def update_global_payload(event_type: str, payload_data: Dict[str, Any]):
    """
    Update the global payload with new event data.
    Optimized with centralized state management.
    """
    with payload_lock:
        current_time = time.time()

        # High activity detection
        session_duration = current_time - session_state.start_time
        events_per_minute = session_state.total_events / max(session_duration / 60, 1)
        is_high_activity = events_per_minute > session_state.high_activity_threshold

        if is_high_activity and event_type == "scroll_update":
            logger.debug(f"High activity detected ({events_per_minute:.1f} events/min), skipping {event_type}")
            return

        # Update session state
        session_state.latest_event = {
            "type": event_type,
            "data": payload_data,
            "timestamp": current_time
        }
        session_state.last_updated = current_time
        session_state.total_events += 1

        # Update selection tracking
        if event_type in ["mouse_drag", "keyboard_selection"] and payload_data.get("content", {}).get("text"):
            pass  # Selection tracking removed

    # Output and distribution
    import json
    # Persist immediate events (clicks, selections, typing)
    # should_persist = event_type in IMMEDIATE_EVENTS
    # if should_persist:
    #     try:
    #     except Exception:
    #         pass
    with open("payload.json", "w", encoding="utf-8") as f:
        json.dump(payload_data, f, indent=2, ensure_ascii=False)
        
    # Print when debug logging is enabled or for immediate events
    # try:
    #     from config import ENABLE_DEBUG_LOGGING as _DBG
    # except Exception:
    #     _DBG = False
    # if _DBG or (event_type in IMMEDIATE_EVENTS):
    print(json.dumps(payload_data, indent=2, ensure_ascii=False))
    
    
    # Validate word_boxes against content text after saving
    # validate_word_boxes_content(payload_data)
    
    # Send to IPC clients (Electron) with debounce except for immediate events
    # try:
    #     global last_ipc_send_time
    #     now = time.time()
    #     if event_type in IMMEDIATE_EVENTS or (now - last_ipc_send_time) >= IPC_MIN_INTERVAL_SECONDS:
    from ipc_server import send_to_clients
    send_to_clients(payload_data)
    #         last_ipc_send_time = now
    #         logger.debug("Sent payload to IPC clients (event: %s)", event_type)
    #     else:
    #         logger.debug("Debounced IPC send for event: %s", event_type)
    # except Exception as e:
    #     logger.debug(f"Failed to send to clients: {e}")

def get_global_payload() -> Dict[str, Any]:
    """Get a copy of the current global payload (thread-safe)."""
    with payload_lock:
        return {
            "latest_event": session_state.latest_event,
            "last_updated": session_state.last_updated,
            "session_info": {
                "start_time": session_state.start_time,
                "total_events": session_state.total_events,
                "high_activity_threshold": session_state.high_activity_threshold
            }
        }

def get_latest_event(event_type: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Get the latest event data from global payload."""
    with payload_lock:
        if not session_state.latest_event:
            return None

        if event_type:
            return (session_state.latest_event.get("data")
                   if session_state.latest_event.get("type") == event_type
                   else None)

        return session_state.latest_event.get("data")


# ============================================================================
# PAYLOAD EXTRACTION (OPTIMIZED)
# ============================================================================

@performance_guard(threshold_ms=100)
def extract_payload(control, x: Optional[int] = None, y: Optional[int] = None,
                   prefer_selection: bool = True, detection_context: str = "unknown",
                   bypass_throttle: bool = False, extraction_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Optimized payload extraction with force-stop support and improved performance.
    """
    extraction_start_time = time.perf_counter()

    # FORCE-STOP: Check if extraction was cancelled before starting
    if extraction_id and is_extraction_cancelled(extraction_id):
        logger.debug(f"🛑 FORCE-STOP: Extraction {extraction_id} cancelled before starting")
        return None

    # Extraction pipeline
    raw_data, extraction_type = _extract_data(control, prefer_selection, x, y, extraction_id)
    if not raw_data:
        return None

    # FORCE-STOP: Check cancellation after data extraction
    if extraction_id and is_extraction_cancelled(extraction_id):
        logger.debug(f"🛑 FORCE-STOP: Extraction {extraction_id} cancelled after data extraction")
        return None

    # Build base payload
    text_value = raw_data.get("text", "") or raw_data.get("Value", "").strip("'\"")
    payload = payload_builder.build_base_payload(control, detection_context, text_value)

    # Add enrichment for non-typing events
    if detection_context != "typing":
        # FORCE-STOP: Check cancellation before enrichment
        if extraction_id and is_extraction_cancelled(extraction_id):
            logger.debug(f"🛑 FORCE-STOP: Extraction {extraction_id} cancelled before enrichment")
            return None

        enrichment_start = time.perf_counter()
        payload = payload_builder.enrich_payload(
            payload, control, raw_data, extraction_type,
            detection_context, extraction_start_time, x, y
        )
        enrichment_time = (time.perf_counter() - enrichment_start) * 1000
        if enrichment_time > 50:  # Log if > 50ms
            logger.debug(f"🐌 Enrichment took {enrichment_time:.1f}ms")

    # FORCE-STOP: Check cancellation before word boxes
    if extraction_id and is_extraction_cancelled(extraction_id):
        logger.debug(f"🛑 FORCE-STOP: Extraction {extraction_id} cancelled before word boxes")
        return None

    # Add word boxes for interactive events
    payload_builder.add_word_boxes(payload, control, detection_context)

    # FORCE-STOP: Clean up if completed successfully
    if extraction_id:
        cleanup_extraction(extraction_id)

    # Final debug check
    word_boxes_in_payload = payload.get("content", {}).get("word_boxes", [])
    logger.info("🎯 FINAL PAYLOAD CHECK: %d word_boxes in final payload", len(word_boxes_in_payload))

    return payload

def _extract_data(control, prefer_selection: bool, x: Optional[int], y: Optional[int], extraction_id: Optional[str] = None) -> Tuple[Dict, str]:
    """Extract data using selection or full extraction."""
    raw_data = {}
    extraction_type = "none"

    # Try selection first if preferred
    if prefer_selection and control:
        # FORCE-STOP: Check cancellation before selection
        if extraction_id and is_extraction_cancelled(extraction_id):
            logger.debug(f"🛑 FORCE-STOP: Extraction {extraction_id} cancelled before selection")
            return {}, "none"

        try:
            selection_start = time.perf_counter()
            selection_data, selection_control = find_control_with_selection()
            selection_time = (time.perf_counter() - selection_start) * 1000
            if selection_time > 50:  # Log if > 50ms
                logger.debug(f"🐌 Selection detection took {selection_time:.1f}ms")

            logger.debug(f"Selection check: data={bool(selection_data)}, "
                        f"text='{selection_data.get('text', '') if selection_data else 'None'}'")

            if selection_data and selection_data.get("text", "").strip():
                if selection_control:
                    raw_data = selection_data
                    extraction_type = "selection"
                    control = selection_control
                    logger.debug(f"Using selection data: text='{selection_data['text'][:100]}...'")
            else:
                logger.debug("Selection data rejected: empty or invalid")
        except Exception as e:
            logger.debug(f"Selection detection failed: {e}")

    # Fallback to full extraction
    if extraction_type == "none" and control:
        # FORCE-STOP: Check cancellation before full extraction
        if extraction_id and is_extraction_cancelled(extraction_id):
            logger.debug(f"🛑 FORCE-STOP: Extraction {extraction_id} cancelled before full extraction")
            return {}, "none"

        try:
            extraction_start = time.perf_counter()
            output_data, _, _ = extract_control_data(control, x, y)
            extraction_time = (time.perf_counter() - extraction_start) * 1000
            if extraction_time > 50:  # Log if > 50ms
                logger.debug(f"🐌 Control extraction took {extraction_time:.1f}ms")

            raw_data = output_data
            extraction_type = "full"
        except Exception as e:
            logger.debug(f"Full extraction failed: {e}")

    return raw_data, extraction_type


# ============================================================================
# WORD UPDATE MANAGEMENT (OPTIMIZED)
# ============================================================================


def schedule_word_update_locked():
    """Schedule a word update with optimized timer management."""
    global word_update_timer
    if not control_state.control:
        return

    with word_update_lock:
        if word_update_timer:
            word_update_timer.cancel()
        word_update_timer = threading.Timer(WORD_UPDATE_DELAY, update_active_control_word_boxes)
        word_update_timer.daemon = True
        word_update_timer.start()

def schedule_trailing_word_update_locked():
    """Schedule a trailing word update with longer delay."""
    global word_update_trailing_timer
    if not control_state.control:
        return

    with word_update_lock:
        if word_update_trailing_timer:
            word_update_trailing_timer.cancel()
        word_update_trailing_timer = threading.Timer(REFLOW_UPDATE_DELAY, update_active_control_word_boxes)
        word_update_trailing_timer.daemon = True
        word_update_trailing_timer.start()

@performance_guard(threshold_ms=200)
def update_active_control_word_boxes():
    """Optimized word box update with improved error handling."""
    with active_control_lock:
        if not control_state.control:
            return
        control = control_state.control

    with com_context():
        try:
            # Extract current data
            current_value = find_value_recursive(control)

            with active_control_lock:
                if control != control_state.control:
                    return  # Control changed during processing

                control_state.data = control_state.data or {}
                stored_value = control_state.data.get("Value")

                # Scroll detection removed: always proceed without scroll gating

                # Check for changes
                text_changed = stored_value != current_value

                if text_changed:
                    logger.debug("Data changed, sending IPC update")

                    # Handle typing detection
                    if text_changed:
                        schedule_stop_typing_check()

                    # Update internal state
                    control_state.data.update({
                        "Value": current_value
                    })
                else:
                    logger.debug("Data unchanged, skipping heavy updates")
                    return

            # Compute word boxes only when text changed (after releasing lock)
            current_word_boxes = extract_word_bounding_boxes(control)
            with active_control_lock:
                if control == control_state.control:
                    control_state.data["Word Bounding Boxes"] = current_word_boxes

        except Exception as exc:
            _handle_word_update_error(exc)

def _handle_word_update_error(exc: Exception):
    """Handle word update errors with improved error classification."""
    error_code = getattr(exc, 'hresult', None)

    # Handle known COM errors gracefully
    if error_code == winerror.EVENT_E_ALL_SUBSCRIBERS_FAILED:
        logger.debug("COM event error (control likely invalid)")
        with active_control_lock:
            control_state.control = None
            control_state.data = None
        return
    elif error_code in [winerror.E_FAIL, winerror.E_INVALIDARG]:
        logger.debug("COM access error (control unavailable)")
        return

    # Rate-limited error logging
    if error_limiter.should_log():
        logger.error(f"Unexpected error in word box update: {exc}")


def schedule_scroll_poll_locked():
    """Scroll detection removed: no-op."""
    return None

# ============================================================================
# CLICK PROCESSING (OPTIMIZED)
# ============================================================================

class ClickProcessor:
    """Optimized click processor with consolidated logic."""

    @staticmethod
    def process_editable_control_click(new_control, x: int, y: int, bypass_throttle: bool):
        """Process click on editable control with optimized logic."""
        global last_typing_text

        is_same_control = new_control == control_state.control

        # Always process clicks - no same control spam prevention

        # Extract payload
        payload = extract_payload(
            new_control, x=x, y=y, prefer_selection=True,
            detection_context="mouse_click", bypass_throttle=bypass_throttle
        )

        if payload is None:
            logger.debug("Skipped extraction due to throttling")
            return

        # Update global state
        update_global_payload("mouse_click", payload)

        # Update control state
        if not is_same_control:
            control_state.control = new_control
            control_state.data = {
                "Value": payload.get("content", {}).get("text", ""),
                "Word Bounding Boxes": []
            }
            last_typing_text = payload.get("content", {}).get("text", "")

            # Scroll detection removed

        # Update last text tracking
        text_content = payload.get("content", {}).get("text", "")
        control_state.data['last_text'] = text_content

        # Schedule word updates promptly after click to initialize typing tracking
        schedule_word_update_locked()
        schedule_trailing_word_update_locked()

    @staticmethod
    def process_non_editable_control_click(clicked_control, x: int, y: int):
        """Process click on non-editable control by emitting a minimal payload."""
        try:
            base = payload_builder.build_base_payload(clicked_control, "mouse_click")
            # Ultra-light UI section: only type, editable=false, and click point
            ui_section = {"control": {}, "position": {}}
            try:
                ui_section["control"] = {
                    "type": getattr(clicked_control, 'ControlTypeName', "Unknown"),
                    "editable": False,
                }
            except Exception:
                ui_section["control"] = {"editable": False}
            try:
                ui_section["position"]["click"] = f"({x}, {y})"
            except Exception:
                pass
            base.setdefault("event", {})["ui"] = ui_section
            base["content"] = {"text": ""}
            update_global_payload("mouse_click", base)
        except Exception as _:
            pass
        finally:
            if control_state.control is not None:
                cancel_stop_typing_check()
            control_state.control = None
            control_state.data = None
def process_clicks():
    """Optimized worker thread function to process clicks from the queue."""
    comtypes.CoInitialize()
    try:
        while True:
            try:
                item = click_queue.get()
                if item is None:
                    break

                x, y = item.get("x"), item.get("y")
                bypass_throttle = item.get("bypass_throttle", False)
                logger.debug(f"Processing click at ({x}, {y}) with bypass_throttle={bypass_throttle}")

                # Process click
                with com_context():
                    # Debug: log focused control
                    try:
                        focused_dbg = get_focused_control()
                        if focused_dbg is not None:
                            logger.debug(f"[FOCUS] type={getattr(focused_dbg, 'ControlTypeName', 'Unknown')} name='{getattr(focused_dbg, 'Name', '')}' class='{getattr(focused_dbg, 'ClassName', '')}'")
                    except Exception:
                        pass

                    new_control = get_target_control(x, y)
                    # If the pointed control is not editable, but a focused editable control exists, use it
                    from control_utils import detect_contenteditable_web_control as _detect_web_early
                    is_initially_editable = is_control_editable(new_control) or _detect_web_early(new_control)
                    if not is_initially_editable:
                        focused_ctrl = get_focused_editable_control()
                        if focused_ctrl is not None:
                            logger.debug("Using focused editable control as fallback for extraction")
                            new_control = focused_ctrl

                    # Enhanced control debugging
                    if new_control:
                     
                         logger.debug(f"   control: {new_control}")
                    else:
                        logger.debug(f"❌ No control found at ({x}, {y})")

                    # No need to lock here for separator printing; remove dead code

                    # Final proof-of-editability gate before treating as editable
                    from control_utils import is_control_editable as _prove_editable
                    from control_utils import prove_editable_with_web_fallback as _prove_web
                    from control_utils import find_editable_descendant_at_point as _find_desc
                    from control_utils import find_editable_descendant_any as _find_desc_any
                    from control_utils import find_textpattern_descendant as _find_tp_desc
                    from control_utils import prove_editable_with_legacy_patterns as _prove_legacy
                    from control_utils import detect_contenteditable_web_control as _detect_web
                    # If not auto-focused, try to focus then re-prove
                    proved = _prove_editable(new_control)
                    # Early web contenteditable detection for ProseMirror and similar
                    if not proved:
                        proved = _detect_web(new_control)
                        if proved:
                            logger.debug(f"✅ Web editor detected: {getattr(new_control, 'ControlTypeName', 'Unknown')}")
                    if not proved:
                        if try_focus_control(new_control):
                            proved = _prove_editable(new_control)
                    # If still not proved, search for an editable descendant under the click point (bounded)
                    if not proved:
                        try:
                            descendant = _find_desc(new_control, x, y, max_depth=2, max_children_per_level=30)
                        except Exception:
                            descendant = None
                        if descendant is not None:
                            new_control = descendant
                            proved = _prove_editable(new_control)
                    # As a last resort for rich editors (e.g., ProseMirror), search any editable descendant
                    if not proved:
                        try:
                            descendant2 = _find_desc_any(new_control, max_depth=4, max_children_per_level=100)
                        except Exception:
                            descendant2 = None
                        if descendant2 is not None:
                            new_control = descendant2
                            proved = _prove_editable(new_control)
                    # Web-editor fallback proof
                    if not proved:
                        proved = _prove_web(new_control)
                    # Legacy pattern fallback
                    if not proved:
                        proved = _prove_legacy(new_control)
                    # Web contenteditable detection
                    if not proved:
                        proved = _detect_web(new_control)
                    # Last-chance: locate any descendant with TextPattern and try proving editability on it
                    if not proved:
                        try:
                            tp_node = _find_tp_desc(new_control, max_depth=6, max_children_per_level=200)
                        except Exception:
                            tp_node = None
                        if tp_node is not None:
                            new_control = tp_node
                            proved = _prove_web(new_control) or _prove_editable(new_control) or _prove_legacy(new_control) or _detect_web(new_control)
                    if proved:
                        logger.debug(f"✅ Processing editable control click: {getattr(new_control, 'ControlTypeName', 'Unknown')}")
                        ClickProcessor.process_editable_control_click(
                            new_control, x, y, bypass_throttle
                        )
                    else:
                        logger.debug(f"❌ Processing non-editable control click: {getattr(new_control, 'ControlTypeName', 'Unknown')}")
                        ClickProcessor.process_non_editable_control_click(new_control, x, y)
                            
            except Exception as e:
                # Filter out common COM errors that are not actionable
                error_code = getattr(e, 'hresult', None) if hasattr(e, 'hresult') else None
                if error_code == -2147220991:  # "An event was unable to invoke any of the subscribers"
                    logger.debug(f"Ignoring common COM event error: {e}")
                elif error_limiter.should_log():
                    logger.error(f"Error in click processing: {e}")
                    print(f"Error: {e}")
    finally:
        comtypes.CoUninitialize()


# ============================================================================
# MAIN ENTRY POINT
# ============================================================================

def main():
    """Optimized main entry point with improved error handling."""
    print("UI Element Extractor & Text Selection Detector")
    print("Click on any UI element to capture its information.")
    print("Text selections are automatically detected via mouse drags and keyboard shortcuts (Ctrl+A, Ctrl+C).")
    print("Press Ctrl+C to exit.\n")

    comtypes.CoInitialize()

    try:
        # Start server threads
        server_thread = threading.Thread(target=ipc_server, daemon=True)
        server_thread.start()
        logger.info("IPC server thread started")

        worker_thread = threading.Thread(target=process_clicks, daemon=True)
        worker_thread.start()
        logger.info("Click processor thread started")

        # Create optimized event handlers
        mouse_click_handler = create_mouse_click_handler(
            click_queue, None, com_context, extract_payload
        )
        keyboard_press_handler = create_keyboard_press_handler(
            schedule_word_update_locked, schedule_trailing_word_update_locked,
            schedule_scroll_poll_locked, None, com_context, extract_payload
        )
        keyboard_release_handler = create_keyboard_release_handler()

        # Start listeners
        mouse_listener = mouse.Listener(on_click=mouse_click_handler)
        keyboard_listener = keyboard.Listener(
            on_press=keyboard_press_handler,
            on_release=keyboard_release_handler
        )

        mouse_listener.start()
        keyboard_listener.start()
        logger.info("Mouse and keyboard listeners started")

        # Register Ctrl+A hotkey
        try:
            from event_handlers import start_ctrl_a_hotkey
            start_ctrl_a_hotkey(com_context, extract_payload)
        except Exception:
            pass

        # Main loop
        try:
            while mouse_listener.is_alive() and keyboard_listener.is_alive():
                time.sleep(0.1)
        except KeyboardInterrupt:
            print("\n\nExiting...")
        finally:
            # Cleanup
            mouse_listener.stop()
            keyboard_listener.stop()
            click_queue.put(None)
            mouse_listener.join()
            keyboard_listener.join()

    finally:
        comtypes.CoUninitialize()

if __name__ == "__main__":
    main()


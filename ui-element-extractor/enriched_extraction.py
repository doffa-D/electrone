"""Comprehensive data extraction module for UI controls with all telemetry fields."""

import uiautomation as auto
import comtypes
import time
import sys
import os
import platform
import ctypes
import uuid
import locale
import re
import threading
from enum import Enum
from dataclasses import dataclass, field
from typing import Optional, Dict, List, Any, Tuple
from logger_setup import get_logger
from control_utils import safe_get_pattern

logger = get_logger(__name__)

# Constants
MAX_HIERARCHY_DEPTH = 5
MAX_NAME_LENGTH = 100
STANDARD_DPI = 96.0
BOLD_FONT_WEIGHT_THRESHOLD = 700


@dataclass
class EnrichmentState:
    """Centralized state for enrichment operations."""
    session_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    session_start_time: float = field(default_factory=time.time)
    system_info: Optional[Dict[str, Any]] = None
    dpi_scale_factor: float = 1.0
    text_revision_counter: int = 0
    text_revision_lock: threading.Lock = field(default_factory=threading.Lock)
    
    def get_next_text_revision(self) -> int:
        """Get next text revision number (thread-safe)."""
        with self.text_revision_lock:
            self.text_revision_counter += 1
            return self.text_revision_counter
    
    def get_session_metadata(self) -> Dict[str, Any]:
        """Get session metadata."""
        return {
            "session_id": self.session_id,
            "session_start_time": self.session_start_time,
            "session_uptime_seconds": round(time.time() - self.session_start_time, 2),
        }
    
    def get_system_info(self) -> Dict[str, Any]:
        """Get system information (cached)."""
        if self.system_info is None:
            self._initialize_system_info()
        return self.system_info
    
    def _initialize_system_info(self) -> None:
        """Initialize system information cache."""
        try:
            # Get DPI awareness and scale factor
            try:
                user32 = ctypes.windll.user32
                dpi = user32.GetDpiForSystem()
                self.dpi_scale_factor = dpi / STANDARD_DPI
            except Exception as e:
                logger.debug(f"Error getting DPI: {e}")
                self.dpi_scale_factor = 1.0
            
            self.system_info = {
                "os": platform.system(),
                "os_version": platform.version(),
                "os_release": platform.release(),
                "machine": platform.machine(),
                "processor": platform.processor(),
                "python_version": sys.version,
                "locale": locale.getdefaultlocale()[0] if locale.getdefaultlocale()[0] else "unknown",
                "dpi_scale_factor": self.dpi_scale_factor,
            }
        except Exception as e:
            logger.error(f"Error getting system info: {e}")
            self.system_info = {}
            self.dpi_scale_factor = 1.0


# Global enrichment state
_enrichment_state = EnrichmentState()
_pid_process_cache = {}


class SelectionKind(Enum):
    """Text selection kind (matches C# TextSelectionKind)."""
    SINGLE = "Single"
    DISCRETE = "Discrete"
    DISJOINT = "Disjoint"


class LineHeightRule(Enum):
    """Line height rule (matches C# LineHeightRule)."""
    SINGLE = "Single"
    ONE_AND_HALF = "OneAndHalf"
    DOUBLE = "Double"
    AT_LEAST = "AtLeast"
    EXACTLY = "Exactly"
    MULTIPLE = "Multiple"


class Ia2SelectionStrategy(Enum):
    """IAccessible2 selection strategy (matches C# Ia2SelectionStrategy)."""
    IA2_SET_SELECTION = "Ia2SetSelection"
    IA2_ADD_SELECTION = "Ia2AddSelection"
    IA2_SET_CARET_OFFSET = "Ia2SetCaretOffset"
    SIMULATION = "Simulation"
    UI_AUTOMATION_FALLBACK = "UIAutomationFallback"


class SelectionWaitResult(Enum):
    """Selection wait result (matches C# SelectionWaitResult)."""
    SUCCESS = "Success"
    TIMEOUT = "Timeout"
    FAILED = "Failed"


class TextChangeOrigin(Enum):
    """Text change origin (matches C# TextChangeOrigin)."""
    USER = "User"
    SYSTEM = "System"
    FEEDBACK = "Feedback"
    TOUCH_TYPIST = "TouchTypist"
    AUTOCORRECT = "Autocorrect"


class SelectionStrategy(Enum):
    """Selection strategy used (matches C# implementation)."""
    UI_AUTOMATION = "UIAutomation"
    IACCESSIBLE2 = "IAccessible2"
    VALUE_PATTERN = "ValuePattern"
    LEGACY_IACCESSIBLE = "LegacyIAccessible"
    FALLBACK = "Fallback"


def argb_to_hex(argb_int: int) -> str:
    """Convert ARGB integer to hex string (matches C# format)."""
    if argb_int is None:
        return None
    # ARGB format: 0xAARRGGBB
    return f"#{argb_int & 0xFFFFFF:06X}"


def safe_int_from_attribute(attr_value):
    """Safely convert a UI Automation attribute value to int."""
    if attr_value is None:
        return None
    try:
        # Handle wrapped values with .value attribute
        if hasattr(attr_value, 'value'):
            val = attr_value.value
            if val is None:
                return None
            # Skip bytes/bytearray
            if isinstance(val, (bytes, bytearray)):
                return None
            # Try to convert to int
            if isinstance(val, (int, float)):
                return int(val)
            if isinstance(val, str):
                return int(float(val))
        # Handle direct numeric values
        elif isinstance(attr_value, (int, float)):
            return int(attr_value)
        elif isinstance(attr_value, str):
            return int(float(attr_value))
    except (ValueError, TypeError):
        pass
    return None

def safe_str_from_attribute(attr_value):
    """Safely convert a UI Automation attribute value to string, filtering out COM pointers."""
    if attr_value is None:
        return None
    try:
        # Handle wrapped values with .value attribute
        if hasattr(attr_value, 'value'):
            val = attr_value.value
            if val is None:
                return None
            # Skip bytes/bytearray and COM pointers
            if isinstance(val, (bytes, bytearray)):
                return None
            # Convert to string and check for COM pointer patterns
            str_val = str(val)
            # Filter out COM pointer strings like "<POINTER(IUnknown) ptr=..."
            if str_val.startswith('<POINTER') or 'ptr=' in str_val:
                return None
            return str_val if str_val else None
        # Handle direct values
        elif isinstance(attr_value, (int, float, str)):
            str_val = str(attr_value)
            if str_val.startswith('<POINTER') or 'ptr=' in str_val:
                return None
            return str_val if str_val else None
    except Exception:
        pass
    return None


def get_next_text_revision() -> int:
    """Get next text revision number (incremental counter)."""
    return _enrichment_state.get_next_text_revision()


def calculate_paragraph_ranges(text: str) -> List[Dict[str, int]]:
    """Calculate paragraph boundary ranges (matches C# Range structure)."""
    if not text:
        return []
    
    paragraphs = []
    lines = text.split('\n')
    current_offset = 0
    
    for line in lines:
        line_length = len(line)
        if line_length > 0 or current_offset < len(text):
            paragraphs.append({
                "start": current_offset,
                "end": current_offset + line_length,
                "length": line_length
            })
        current_offset += line_length + 1  # +1 for newline
    
    return paragraphs


def get_executable_info(control) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """Get executable name, version, and domain from process."""
    executable_name = None
    executable_version = None
    domain = None
    
    try:
        process_id = getattr(control, 'ProcessId', None)
        if process_id:
            global _pid_process_cache
            cached = _pid_process_cache.get(process_id)
            if cached:
                executable_name, executable_version = cached
            else:
                import psutil
                try:
                    process = psutil.Process(process_id)
                    executable_name = process.name()
                    # Try to get version (best effort)
                    try:
                        exe_path = process.exe()
                        if exe_path and os.path.exists(exe_path):
                            import win32api
                            info = win32api.GetFileVersionInfo(exe_path, '\\')
                            version = f"{info['FileVersionMS'] >> 16}.{info['FileVersionMS'] & 0xFFFF}.{info['FileVersionLS'] >> 16}.{info['FileVersionLS'] & 0xFFFF}"
                            executable_version = version
                    except Exception as e:
                        # Suppress ERROR_RESOURCE_TYPE_NOT_FOUND (1813)
                        if not (isinstance(e, tuple) and len(e) > 0 and e[0] == 1813):
                            logger.debug(f"Failed to get version info: {e}")
                    _pid_process_cache[process_id] = (executable_name, executable_version)
                except Exception as e:
                    logger.debug(f"Error: {e}")
                    
        # Try to extract domain for web controls
        framework_id = getattr(control, 'FrameworkId', None)
        if framework_id in ['Chrome', 'Edge', 'Firefox']:
            # Try to get URL from control name or automation properties
            control_name = getattr(control, 'Name', '')
            if 'http://' in control_name or 'https://' in control_name:
                import urllib.parse
                try:
                    parsed = urllib.parse.urlparse(control_name)
                    domain = parsed.netloc
                except Exception as e:
                    logger.debug(f"Error: {e}")
                    
    except Exception as e:
        logger.debug(f"Error: {e}")
        logger.debug(f"Error getting executable info: {e}")
    
    return executable_name, executable_version, domain


def get_system_info() -> Dict[str, Any]:
    """Get system information (cached)."""
    return _enrichment_state.get_system_info()


def get_session_metadata() -> Dict[str, Any]:
    """Get session metadata."""
    return _enrichment_state.get_session_metadata()


def get_timestamp_data() -> Dict[str, str]:
    """Get timestamp information - simplified to avoid duplication."""
    return {
        "timezone": time.tzname[0] if time.daylight == 0 else time.tzname[1],
    }


def detect_language(text: str) -> Optional[str]:
    """Detect language from text (simple heuristic based on unicode ranges)."""
    if not text or len(text) < 5:
        return None
    
    # Simple detection based on character ranges
    has_cyrillic = bool(re.search(r'[\u0400-\u04FF]', text))
    has_arabic = bool(re.search(r'[\u0600-\u06FF]', text))
    has_chinese = bool(re.search(r'[\u4E00-\u9FFF]', text))
    has_japanese = bool(re.search(r'[\u3040-\u309F\u30A0-\u30FF]', text))
    has_korean = bool(re.search(r'[\uAC00-\uD7AF]', text))
    has_latin = bool(re.search(r'[a-zA-Z]', text))
    
    if has_chinese:
        return "zh"
    elif has_japanese:
        return "ja"
    elif has_korean:
        return "ko"
    elif has_cyrillic:
        return "ru"
    elif has_arabic:
        return "ar"
    elif has_latin:
        return "en"  # Default to English for Latin script
    
    return None


def get_control_hierarchy(control, max_depth: int = 5) -> List[Dict[str, Any]]:
    """Extract control hierarchy path from root to current control."""
    hierarchy = []
    current = control
    depth = 0
    
    try:
        while current and depth < max_depth:
            hierarchy.insert(0, {
                "control_type": getattr(current, 'ControlTypeName', 'Unknown'),
                "name": getattr(current, 'Name', '')[:100],  # Truncate long names
                "automation_id": getattr(current, 'AutomationId', ''),
                "class_name": getattr(current, 'ClassName', ''),
                "depth": depth,
            })
            try:
                current = current.GetParentControl()
                depth += 1
            except Exception as e:
                logger.debug(f"Error: {e}")
                
                break
    except Exception as e:
        logger.debug(f"Error building control hierarchy: {e}")
    
    return hierarchy


def get_control_state(control) -> Dict[str, Any]:
    """Extract comprehensive control state information."""
    state = {
        "is_enabled": getattr(control, 'IsEnabled', None),
        "is_keyboard_focusable": getattr(control, 'IsKeyboardFocusable', None),
        "has_keyboard_focus": getattr(control, 'HasKeyboardFocus', None),
        "is_offscreen": getattr(control, 'IsOffscreen', None),
        "is_password": getattr(control, 'IsPassword', None),
        "is_content_element": getattr(control, 'IsContentElement', None),
        "is_control_element": getattr(control, 'IsControlElement', None),
    }
    
    # Try to get additional state from patterns
    try:
        # ValuePattern for read-only state - check if pattern is available first
        if hasattr(control, 'GetValuePattern'):
            try:
                # Check if ValuePattern is available using proper property
                is_available = control.GetPropertyValue(auto.PropertyId.IsValuePatternAvailableProperty)
                if is_available:
                    value_pattern = safe_get_pattern(control, 'ValuePattern')
                    if value_pattern:
                        state["is_readonly"] = getattr(value_pattern, 'IsReadOnly', None)
            except (comtypes.COMError, AttributeError) as e:
                logger.debug(f"Error: {e}")
            except Exception:
                # Fallback: try to get pattern directly
                try:
                    value_pattern = safe_get_pattern(control, 'ValuePattern')
                    if value_pattern:
                        state["is_readonly"] = getattr(value_pattern, 'IsReadOnly', None)
                except (comtypes.COMError, AttributeError) as e:
                    logger.debug(f"Error: {e}")
                    
        
        # TogglePattern for toggle state
        if hasattr(control, 'GetTogglePattern'):
            try:
                # Check if TogglePattern is available using proper property
                is_available = control.GetPropertyValue(auto.PropertyId.IsTogglePatternAvailableProperty)
                if is_available:
                    toggle_pattern = safe_get_pattern(control, 'TogglePattern')
                    if toggle_pattern:
                        state["toggle_state"] = getattr(toggle_pattern, 'ToggleState', None)
            except (comtypes.COMError, AttributeError) as e:
                logger.debug(f"Error: {e}")
            except Exception:
                # Fallback: try to get pattern directly
                try:
                    toggle_pattern = safe_get_pattern(control, 'TogglePattern')
                    if toggle_pattern:
                        state["toggle_state"] = getattr(toggle_pattern, 'ToggleState', None)
                except (comtypes.COMError, AttributeError) as e:
                    logger.debug(f"Error: {e}")
                    
        
        # WindowPattern for window state
        if hasattr(control, 'GetWindowPattern'):
            try:
                # Check if WindowPattern is available using proper property
                is_available = control.GetPropertyValue(auto.PropertyId.IsWindowPatternAvailableProperty)
                if is_available:
                    window_pattern = safe_get_pattern(control, 'WindowPattern')
                    if window_pattern:
                        state["is_modal"] = getattr(window_pattern, 'IsModal', None)
                        state["is_topmost"] = getattr(window_pattern, 'IsTopmost', None)
                        state["window_interaction_state"] = getattr(window_pattern, 'WindowInteractionState', None)
                        state["window_visual_state"] = getattr(window_pattern, 'WindowVisualState', None)
            except (comtypes.COMError, AttributeError) as e:
                logger.debug(f"Error: {e}")
            except Exception:
                # Fallback: try to get pattern directly
                try:
                    window_pattern = safe_get_pattern(control, 'WindowPattern')
                    if window_pattern:
                        state["is_modal"] = getattr(window_pattern, 'IsModal', None)
                        state["is_topmost"] = getattr(window_pattern, 'IsTopmost', None)
                        state["window_interaction_state"] = getattr(window_pattern, 'WindowInteractionState', None)
                        state["window_visual_state"] = getattr(window_pattern, 'WindowVisualState', None)
                except (comtypes.COMError, AttributeError) as e:
                    logger.debug(f"Error: {e}")
                    
    except Exception as e:
        logger.debug(f"Error getting extended control state: {e}")
    
    return state


def get_scroll_position(control) -> Optional[Dict[str, Any]]:
    """Extract scroll position if control supports scrolling."""
    try:
        if hasattr(control, 'GetScrollPattern'):
            try:
                # Check if ScrollPattern is available using proper property
                is_available = control.GetPropertyValue(auto.PropertyId.IsScrollPatternAvailableProperty)
                if is_available:
                    scroll_pattern = safe_get_pattern(control, 'ScrollPattern')
                    if scroll_pattern:
                        return {
                            "horizontally_scrollable": getattr(scroll_pattern, 'HorizontallyScrollable', False),
                            "vertically_scrollable": getattr(scroll_pattern, 'VerticallyScrollable', False),
                            "horizontal_scroll_percent": getattr(scroll_pattern, 'HorizontalScrollPercent', -1),
                            "vertical_scroll_percent": getattr(scroll_pattern, 'VerticalScrollPercent', -1),
                            "horizontal_view_size": getattr(scroll_pattern, 'HorizontalViewSize', 100),
                            "vertical_view_size": getattr(scroll_pattern, 'VerticalViewSize', 100),
                        }
            except Exception:
                # Fallback: try to get pattern directly
                try:
                    scroll_pattern = safe_get_pattern(control, 'ScrollPattern')
                    if scroll_pattern:
                        return {
                            "horizontally_scrollable": getattr(scroll_pattern, 'HorizontallyScrollable', False),
                            "vertically_scrollable": getattr(scroll_pattern, 'VerticallyScrollable', False),
                            "horizontal_scroll_percent": getattr(scroll_pattern, 'HorizontalScrollPercent', -1),
                            "vertical_scroll_percent": getattr(scroll_pattern, 'VerticalScrollPercent', -1),
                            "horizontal_view_size": getattr(scroll_pattern, 'HorizontalViewSize', 100),
                            "vertical_view_size": getattr(scroll_pattern, 'VerticalViewSize', 100),
                        }
                except (comtypes.COMError, AttributeError) as e:
                    logger.debug(f"Error getting scroll position: {e}")
    except (comtypes.COMError, AttributeError) as e:
        logger.debug(f"Error getting scroll position: {e}")
    
    return None


def get_viewport_info(control) -> Optional[Dict[str, Any]]:
    """Extract viewport and visible area information."""
    try:
        bounding_rect = getattr(control, 'BoundingRectangle', None)
        if bounding_rect:
            return {
                "left": getattr(bounding_rect, 'left', None),
                "top": getattr(bounding_rect, 'top', None),
                "right": getattr(bounding_rect, 'right', None),
                "bottom": getattr(bounding_rect, 'bottom', None),
                "width": bounding_rect.width() if hasattr(bounding_rect, 'width') else None,
                "height": bounding_rect.height() if hasattr(bounding_rect, 'height') else None,
            }
    except Exception as e:
        logger.debug(f"Error getting viewport info: {e}")
    
    return None


def get_aria_properties(control) -> Optional[Dict[str, str]]:
    """Extract ARIA properties for web content."""
    aria_props = {}
    
    try:
        aria_properties = getattr(control, 'AriaProperties', None)
        if aria_properties:
            aria_props["aria_properties"] = aria_properties
        
        aria_role = getattr(control, 'AriaRole', None)
        if aria_role:
            aria_props["aria_role"] = aria_role
    except Exception as e:
        logger.debug(f"Error getting ARIA properties: {e}")
    
    return aria_props if aria_props else None


def get_text_statistics(text: str) -> Dict[str, int]:
    """Calculate text statistics."""
    if not text:
        return {
            "character_count": 0,
            "word_count": 0,
            "line_count": 0,
            "whitespace_count": 0,
        }
    
    return {
        "character_count": len(text),
        "word_count": len(text.split()),
        "line_count": text.count('\n') + 1,
        "whitespace_count": sum(1 for c in text if c.isspace()),
        "alphanumeric_count": sum(1 for c in text if c.isalnum()),
    }


def extract_text_formatting(control) -> Optional[Dict[str, Any]]:
    """Extract text formatting information from TextPattern (C#-compatible types)."""
    formatting = {}
    
    try:
        if hasattr(control, 'GetTextPattern'):
            try:
                # Check if TextPattern is available using proper property
                is_available = control.GetPropertyValue(auto.PropertyId.IsTextPatternAvailableProperty)
                if is_available:
                    text_pattern = safe_get_pattern(control, 'TextPattern')
                    if text_pattern:
                        try:
                            doc_range = text_pattern.DocumentRange
                            if doc_range:
                                # Font family (string)
                                try:
                                    font_name = doc_range.GetAttributeValue(auto.TextAttributeId.FontNameAttribute)
                                    font_family = safe_str_from_attribute(font_name)
                                    if font_family:
                                        formatting["font_family"] = font_family
                                except Exception as e:
                                    logger.debug(f"Error getting font family: {e}")
                                    
                                
                                # Font size (string, matches C#)
                                try:
                                    font_size = doc_range.GetAttributeValue(auto.TextAttributeId.FontSizeAttribute)
                                    size_str = safe_str_from_attribute(font_size)
                                    if size_str:
                                        formatting["font_size"] = size_str
                                except Exception as e:
                                    logger.debug(f"Error getting font size: {e}")
                                    
                                
                                # Font weight and bold
                                try:
                                    font_weight = doc_range.GetAttributeValue(auto.TextAttributeId.FontWeightAttribute)
                                    weight_val = safe_int_from_attribute(font_weight)
                                    if weight_val:
                                        formatting["font_weight"] = weight_val
                                        formatting["is_bold"] = weight_val >= 700
                                except Exception as e:
                                    logger.debug(f"Error getting font weight: {e}")
                                    
                                
                                # Italic
                                try:
                                    is_italic = doc_range.GetAttributeValue(auto.TextAttributeId.IsItalicAttribute)
                                    if is_italic and hasattr(is_italic, 'value'):
                                        formatting["is_italic"] = bool(is_italic.value)
                                except Exception as e:
                                    logger.debug(f"Error: {e}")
                                    
                                
                                # Font color (hex string, matches C#)
                                try:
                                    foreground_color = doc_range.GetAttributeValue(auto.TextAttributeId.ForegroundColorAttribute)
                                    color_val = safe_int_from_attribute(foreground_color)
                                    if color_val:
                                        formatting["font_color"] = argb_to_hex(color_val)
                                except Exception as e:
                                    logger.debug(f"Error getting font color: {e}")
                                    
                                
                                # Background color (hex string, matches C#)
                                try:
                                    background_color = doc_range.GetAttributeValue(auto.TextAttributeId.BackgroundColorAttribute)
                                    bg_color_val = safe_int_from_attribute(background_color)
                                    if bg_color_val:
                                        formatting["background_color"] = argb_to_hex(bg_color_val)
                                except Exception as e:
                                    logger.debug(f"Error getting background color: {e}")
                                    
                                
                                # Text indent (string) - safe handling of COM pointers
                                try:
                                    text_indent = doc_range.GetAttributeValue(auto.TextAttributeId.IndentationFirstLineAttribute)
                                    if text_indent:
                                        # Check if it's a COM pointer or has a value attribute
                                        if hasattr(text_indent, 'value'):
                                            indent_val = text_indent.value
                                            if indent_val is not None and not isinstance(indent_val, (int, type(None))):
                                                # Skip if it's a COM pointer (IUnknown) or not convertible
                                                try:
                                                    # Try to convert to string, but avoid COM pointers
                                                    str_val = str(indent_val)
                                                    if not str_val.startswith('<POINTER') and not str_val.startswith('&lt;POINTER'):
                                                        formatting["text_indent"] = str_val
                                                except Exception as e:
                                                    logger.debug(f"Error: {e}")
                                                    
                                except Exception as e:
                                    logger.debug(f"Error: {e}")
                                    
                                
                                # Line height (string) - safe handling of COM pointers
                                try:
                                    line_spacing = doc_range.GetAttributeValue(auto.TextAttributeId.LineSpacingAttribute)
                                    if line_spacing:
                                        # Check if it's a COM pointer or has a value attribute
                                        if hasattr(line_spacing, 'value'):
                                            spacing_val = line_spacing.value
                                            if spacing_val is not None and not isinstance(spacing_val, (int, type(None))):
                                                # Skip if it's a COM pointer (IUnknown) or not convertible
                                                try:
                                                    # Try to convert to string, but avoid COM pointers
                                                    str_val = str(spacing_val)
                                                    if not str_val.startswith('<POINTER') and not str_val.startswith('&lt;POINTER'):
                                                        formatting["line_height"] = str_val
                                                except Exception as e:
                                                    logger.debug(f"Error: {e}")
                                                    
                                except Exception as e:
                                    logger.debug(f"Error: {e}")
                                    
                                
                                # Read-only
                                try:
                                    is_readonly = doc_range.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                                    if is_readonly and hasattr(is_readonly, 'value'):
                                        formatting["is_readonly"] = bool(is_readonly.value)
                                except Exception as e:
                                    logger.debug(f"Error: {e}")
                                    
                                
                        except Exception as e:
                            logger.debug(f"Error: {e}")
                            logger.debug(f"Error extracting text formatting: {e}")
            except Exception:
                # Fallback: try to get pattern directly if property check fails
                try:
                    text_pattern = safe_get_pattern(control, 'TextPattern')
                    if text_pattern:
                        # Only get basic properties to avoid COM errors
                        try:
                            doc_range = text_pattern.DocumentRange
                            if doc_range:
                                # Just try to get font family as a basic check
                                try:
                                    font_name = doc_range.GetAttributeValue(auto.TextAttributeId.FontNameAttribute)
                                    if font_name and hasattr(font_name, 'value') and font_name.value:
                                        formatting["font_family"] = str(font_name.value)
                                except Exception:
                                    pass
                        except Exception as e:
                            logger.debug(f"Error in fallback text formatting extraction: {e}")
                except (comtypes.COMError, AttributeError) as e:
                    logger.debug(f"Error getting text pattern for formatting: {e}")
    except Exception as e:
        logger.debug(f"Error: {e}")
        logger.debug(f"Error getting text pattern for formatting: {e}")
    
    return formatting if formatting else None


def get_caret_position(control) -> Optional[Dict[str, Any]]:
    """Extract caret/cursor position information with chunk context."""
    caret_info = {}
    
    try:
        if hasattr(control, 'GetTextPattern'):
            try:
                # Check if TextPattern is available using proper property
                is_available = control.GetPropertyValue(auto.PropertyId.IsTextPatternAvailableProperty)
                if is_available:
                    text_pattern = safe_get_pattern(control, 'TextPattern')
                    if text_pattern:
                        try:
                            # Get selection ranges (caret is a zero-length selection)
                            selection_ranges = text_pattern.GetSelection()
                            if selection_ranges and len(selection_ranges) > 0:
                                selection_range = selection_ranges[0]
                                
                                # Try to get the caret position as character offset
                                try:
                                    doc_range = text_pattern.DocumentRange
                                    if doc_range and selection_range:
                                        # Skip CompareEndpoints for now - it causes COM compatibility issues
                                        # with many controls especially Chrome/Electron apps
                                        logger.debug("Skipping caret offset calculation (CompareEndpoints compatibility issues)")
                                        # Could implement alternative caret detection methods here if needed
                                except Exception as e:
                                    logger.debug(f"Error getting caret offset: {e}")
                                    
                                
                                # Try to get caret bounding rectangle
                                try:
                                    caret_rects = selection_range.GetBoundingRectangles()
                                    # Validate that we got a proper list/array of rectangles
                                    if caret_rects and hasattr(caret_rects, '__len__') and len(caret_rects) > 0:
                                        first_rect = caret_rects[0]
                                        # Make sure first_rect has the expected attributes
                                        if hasattr(first_rect, 'left') or hasattr(first_rect, 'top'):
                                            caret_info["caret_rect"] = {
                                                "left": getattr(first_rect, 'left', None),
                                                "top": getattr(first_rect, 'top', None),
                                                "right": getattr(first_rect, 'right', None),
                                                "bottom": getattr(first_rect, 'bottom', None),
                                            }
                                except (comtypes.COMError, AttributeError) as e:
                                    # Expected - some controls don't support GetBoundingRectangles
                                    logger.debug(f"GetBoundingRectangles not available for caret: {e}")
                                except Exception as e:
                                    logger.debug(f"Error getting caret rectangle: {e}")
                                    
                                
                                # Check if it's a caret (zero-length) or selection
                                try:
                                    selected_text = selection_range.GetText(-1)
                                    caret_info["is_caret"] = not selected_text or len(selected_text) == 0
                                    caret_info["selection_length"] = len(selected_text) if selected_text else 0
                                except Exception as e:
                                    logger.debug(f"Error: {e}")
                                    
                                
                        except Exception as e:
                            logger.debug(f"Error getting caret position: {e}")
            except Exception:
                # Fallback: try to get pattern directly
                try:
                    text_pattern = safe_get_pattern(control, 'TextPattern')
                    if text_pattern:
                        try:
                            selection_ranges = text_pattern.GetSelection()
                            if selection_ranges and len(selection_ranges) > 0:
                                selection_range = selection_ranges[0]
                                try:
                                    selected_text = selection_range.GetText(-1)
                                    caret_info["is_caret"] = not selected_text or len(selected_text) == 0
                                    caret_info["selection_length"] = len(selected_text) if selected_text else 0
                                except Exception:
                                    pass
                        except Exception as e:
                            logger.debug(f"Error in fallback caret position: {e}")
                except (comtypes.COMError, AttributeError) as e:
                    logger.debug(f"Error getting text pattern for caret: {e}")
    except Exception as e:
        logger.debug(f"Error getting text pattern for caret: {e}")
    
    return caret_info if caret_info else None


def extract_multi_selection(control) -> Optional[List[Dict[str, Any]]]:
    """Extract multiple selection ranges if supported."""
    selections = []
    
    try:
        if hasattr(control, 'GetTextPattern'):
            try:
                # Check if TextPattern is available using proper property
                is_available = control.GetPropertyValue(auto.PropertyId.IsTextPatternAvailableProperty)
                if is_available:
                    text_pattern = safe_get_pattern(control, 'TextPattern')
                    if text_pattern:
                        try:
                            selection_ranges = text_pattern.GetSelection()
                            if selection_ranges and len(selection_ranges) > 1:
                                # Multiple selections detected
                                for idx, sel_range in enumerate(selection_ranges):
                                    try:
                                        text = sel_range.GetText(-1)
                                        if text:
                                            rects = sel_range.GetBoundingRectangles()
                                            rectangles = []
                                            if rects:
                                                for rect in rects:
                                                    rectangles.append({
                                                        "left": getattr(rect, 'left', None),
                                                        "top": getattr(rect, 'top', None),
                                                        "right": getattr(rect, 'right', None),
                                                        "bottom": getattr(rect, 'bottom', None),
                                                    })
                                            
                                            selections.append({
                                                "index": idx,
                                                "text": text,
                                                "length": len(text),
                                                "rectangles": rectangles,
                                            })
                                    except Exception as e:
                                        logger.debug(f"Error: {e}")
                                        
                                        continue
                        except Exception as e:
                            logger.debug(f"Error extracting multi-selection: {e}")
            except Exception:
                # Fallback: try to get pattern directly
                try:
                    text_pattern = safe_get_pattern(control, 'TextPattern')
                    if text_pattern:
                        try:
                            selection_ranges = text_pattern.GetSelection()
                            if selection_ranges and len(selection_ranges) > 1:
                                for idx, sel_range in enumerate(selection_ranges):
                                    try:
                                        text = sel_range.GetText(-1)
                                        if text:
                                            selections.append({
                                                "index": idx,
                                                "text": text,
                                                "length": len(text),
                                                "rectangles": [],  # Skip rectangles in fallback
                                            })
                                    except Exception:
                                        continue
                        except Exception as e:
                            logger.debug(f"Error in fallback multi-selection: {e}")
                except (comtypes.COMError, AttributeError) as e:
                    logger.debug(f"Error getting text pattern for multi-selection: {e}")
    except Exception as e:
        logger.debug(f"Error getting text pattern for multi-selection: {e}")
    
    return selections if len(selections) > 1 else None


def get_selection_edges_rects(control, selection_range) -> Optional[Dict[str, Any]]:
    """Get start and end edge rectangles for selection (matches C# GetSelectionEdgesRectsAsync)."""
    try:
        # Get bounding rectangles for the selection
        rects = selection_range.GetBoundingRectangles()
        if not rects or len(rects) == 0:
            return None
        
        # Start edge is the first rectangle
        start_rect = rects[0]
        # End edge is the last rectangle
        end_rect = rects[-1]
        
        return {
            "start_edge": {
                "left": getattr(start_rect, 'left', None),
                "top": getattr(start_rect, 'top', None),
                "right": getattr(start_rect, 'right', None),
                "bottom": getattr(start_rect, 'bottom', None),
            },
            "end_edge": {
                "left": getattr(end_rect, 'left', None),
                "top": getattr(end_rect, 'top', None),
                "right": getattr(end_rect, 'right', None),
                "bottom": getattr(end_rect, 'bottom', None),
            }
        }
    except Exception as e:
        logger.debug(f"Error getting selection edge rects: {e}")
        return None


# Removed get_performance_metrics function - now inlined to avoid duplication


def enrich_control_data(
    control,
    base_data: Dict[str, Any],
    extraction_start_time: float,
    interaction_type: str = "click",
    typing_metrics: Optional[Dict[str, Any]] = None
) -> Dict[str, Any]:
    """
    Enrich control data with comprehensive telemetry and metadata (C#-compatible).
    
    Args:
        control: The UI control to extract data from
        base_data: Existing data dictionary to enrich
        extraction_start_time: When the extraction started (for timing)
        interaction_type: Type of interaction (click, selection, etc.)
        typing_metrics: Optional typing metrics from event handlers
    
    Returns:
        Enriched data dictionary with C#-compatible fields
    """
    enriched = base_data.copy()
    
    # EXTRACT ALL TEXT: Remove enrichment limits - enrich ALL text regardless of size
    text_value = base_data.get("Value", "") or base_data.get("text", "")
    if len(str(text_value)) > 50000:  # Only skip for extremely large text (50KB+)
        logger.debug(f"Text extremely large ({len(str(text_value))} chars), using minimal enrichment")
        # Only add essential fields for extremely large text
        enriched["timestamp"] = get_timestamp_data()
        enriched["interaction_type"] = interaction_type
        enriched["extraction_strategy"] = "UIAutomation"
        return enriched
    
    logger.debug(f"Enriching ALL text ({len(str(text_value))} chars) - no size limits")
    
    try:
        # Timestamp metadata (session and system moved to top level)
        enriched["timestamp"] = get_timestamp_data()
        enriched["interaction_type"] = interaction_type
        
        # Control hierarchy
        enriched["control_hierarchy"] = get_control_hierarchy(control)
        
        # Control state
        enriched["control_state"] = get_control_state(control)
        
        # Scroll position
        scroll_pos = get_scroll_position(control)
        if scroll_pos:
            enriched["scroll_position"] = scroll_pos
        
        # Viewport information
        viewport = get_viewport_info(control)
        if viewport:
            enriched["viewport"] = viewport
        
        # ARIA properties for web content
        aria_props = get_aria_properties(control)
        if aria_props:
            enriched["aria"] = aria_props
        
        # Text formatting
        text_formatting = extract_text_formatting(control)
        if text_formatting:
            enriched["text_formatting"] = text_formatting
        
        # Caret position
        caret_pos = get_caret_position(control)
        if caret_pos:
            enriched["caret"] = caret_pos
        
        # Multi-selection support
        multi_sel = extract_multi_selection(control)
        if multi_sel:
            enriched["multi_selection"] = multi_sel
        
        # Text statistics (if text available)
        if "Value" in base_data and base_data["Value"] and base_data["Value"] != "''":
            text_value = base_data["Value"].strip("'\"")
            text_stats = get_text_statistics(text_value)
            enriched["text_statistics"] = text_stats
            
            # Language detection
            detected_lang = detect_language(text_value)
            if detected_lang:
                enriched["detected_language"] = detected_lang
        
        # Framework and provider information
        enriched["ui_framework"] = {
            "framework_id": getattr(control, 'FrameworkId', None),
            "provider_description": getattr(control, 'ProviderDescription', None),
            "native_window_handle": getattr(control, 'NativeWindowHandle', None),
        }
        
        # Additional control properties (simplified)
        enriched["additional_properties"] = {
            "orientation": getattr(control, 'Orientation', None),
            "culture": getattr(control, 'Culture', None),
        }
        
        # Typing metrics (if available)
        if typing_metrics:
            enriched["typing_metrics"] = typing_metrics
        
        # Application context (C# ApplicationInfo)
        executable_name, executable_version, domain = get_executable_info(control)
        enriched["application_info"] = {
            "executable_name": executable_name,
            "executable_version": executable_version,
            "domain": domain,
        }
        
        # Versioned text structure (C# VersionableText) - removed value duplication
        if "Value" in base_data and base_data["Value"] and base_data["Value"] != "''":
            text_value = base_data["Value"].strip("'\"")
            enriched["versionable_text"] = {
                "revision": get_next_text_revision(),
                "paragraphs": calculate_paragraph_ranges(text_value),
                "current_origin": TextChangeOrigin.USER.value,  # Assume user input
            }
        
        # Performance metrics (consolidated timing)
        current_time = time.perf_counter()
        extraction_duration_ms = round((current_time - extraction_start_time) * 1000, 3)
        enriched["performance_metrics"] = {
            "operation_type": interaction_type,
            "total_duration_ms": extraction_duration_ms,
            "extraction_start_time": extraction_start_time,
            "extraction_end_time": current_time,
        }
        
        # Selection strategy (used for text extraction)
        enriched["extraction_strategy"] = SelectionStrategy.UI_AUTOMATION.value
        
    except Exception as e:
        logger.error(f"Error enriching control data: {e}")
        enriched["enrichment_error"] = str(e)
    
    return enriched


def enrich_selection_data(
    control,
    selection_data: Dict[str, Any],
    extraction_start_time: float,
    detection_method: str = "Unknown"
) -> Dict[str, Any]:
    """
    Enrich text selection data with comprehensive metadata.
    
    Args:
        control: The UI control with the selection
        selection_data: Base selection data
        extraction_start_time: When extraction started
        detection_method: How the selection was detected
    
    Returns:
        Enriched selection data
    """
    enriched = selection_data.copy()
    
    try:
        # Timestamp (session and system moved to top level)
        enriched["timestamp"] = get_timestamp_data()
        enriched["detection_method"] = detection_method
        
        # Control hierarchy
        enriched["control_hierarchy"] = get_control_hierarchy(control)
        
        # Control state
        enriched["control_state"] = get_control_state(control)
        
        # Text statistics for selected text
        if "text" in selection_data and selection_data["text"]:
            text_stats = get_text_statistics(selection_data["text"])
            enriched["text_statistics"] = text_stats
            
            # Language detection
            detected_lang = detect_language(selection_data["text"])
            if detected_lang:
                enriched["detected_language"] = detected_lang
        
        # Text formatting
        text_formatting = extract_text_formatting(control)
        if text_formatting:
            enriched["text_formatting"] = text_formatting
        
        # Multi-selection support
        multi_sel = extract_multi_selection(control)
        if multi_sel:
            enriched["multi_selection"] = multi_sel
        
        # Scroll position at time of selection
        scroll_pos = get_scroll_position(control)
        if scroll_pos:
            enriched["scroll_position"] = scroll_pos
        
        # Viewport at time of selection
        viewport = get_viewport_info(control)
        if viewport:
            enriched["viewport"] = viewport
        
        # ARIA properties
        aria_props = get_aria_properties(control)
        if aria_props:
            enriched["aria"] = aria_props
        
        # Framework info
        enriched["ui_framework"] = {
            "framework_id": getattr(control, 'FrameworkId', None),
            "provider_description": getattr(control, 'ProviderDescription', None),
        }
        
        # Application context (C# ApplicationInfo)
        executable_name, executable_version, domain = get_executable_info(control)
        enriched["application_info"] = {
            "executable_name": executable_name,
            "executable_version": executable_version,
            "domain": domain,
        }
        
        # Text Selection Attributes (C# TextSelectionAttributes struct)
        text_selection_attributes = {
            "selection_was_not_made": False,  # We have a selection
            "selection_kind": SelectionKind.SINGLE.value,  # Default to single
            "selected_text": selection_data.get("text"),
        }
        
        # Extract formatting attributes from the selection
        if text_formatting:
            text_selection_attributes["background_color"] = text_formatting.get("background_color")
            text_selection_attributes["font_family"] = text_formatting.get("font_family")
            text_selection_attributes["font_size"] = text_formatting.get("font_size")
            text_selection_attributes["font_color"] = text_formatting.get("font_color")
            text_selection_attributes["text_indent"] = text_formatting.get("text_indent")
            text_selection_attributes["line_height"] = text_formatting.get("line_height")
            # Line height rule - infer from line_height value
            if text_formatting.get("line_height"):
                try:
                    lh_val = float(text_formatting["line_height"])
                    if lh_val == 1.0:
                        text_selection_attributes["line_height_rule"] = LineHeightRule.SINGLE.value
                    elif lh_val == 1.5:
                        text_selection_attributes["line_height_rule"] = LineHeightRule.ONE_AND_HALF.value
                    elif lh_val == 2.0:
                        text_selection_attributes["line_height_rule"] = LineHeightRule.DOUBLE.value
                    else:
                        text_selection_attributes["line_height_rule"] = LineHeightRule.EXACTLY.value
                except Exception as e:
                    logger.debug(f"Error: {e}")
                    
        
        # Selection strategy based on detection method
        if detection_method == "TextPattern":
            text_selection_attributes["ia2_selection_strategy"] = None  # Not using IA2
            enriched["selection_strategy"] = SelectionStrategy.UI_AUTOMATION.value
        elif detection_method == "ValuePattern":
            text_selection_attributes["ia2_selection_strategy"] = None
            enriched["selection_strategy"] = SelectionStrategy.VALUE_PATTERN.value
        else:
            enriched["selection_strategy"] = SelectionStrategy.FALLBACK.value
        
        # Check if selection is cross-chunk (multiple elements)
        text_selection_attributes["is_cross_chunk"] = multi_sel is not None and len(multi_sel) > 1
        
        # Selection wait result (we processed synchronously)
        text_selection_attributes["selection_wait_result"] = SelectionWaitResult.SUCCESS.value
        
        enriched["text_selection_attributes"] = text_selection_attributes
        
        # Versioned text for selection - removed value duplication
        if selection_data.get("text"):
            enriched["versionable_text"] = {
                "revision": get_next_text_revision(),
                "paragraphs": calculate_paragraph_ranges(selection_data["text"]),
                "current_origin": TextChangeOrigin.USER.value,
            }
        
        # Performance metrics (consolidated timing)
        current_time = time.perf_counter()
        extraction_duration_ms = round((current_time - extraction_start_time) * 1000, 3)
        enriched["performance_metrics"] = {
            "operation_type": "text_selection",
            "total_duration_ms": extraction_duration_ms,
            "extraction_start_time": extraction_start_time,
            "extraction_end_time": current_time,
        }
        
    except Exception as e:
        logger.error(f"Error enriching selection data: {e}")
        enriched["enrichment_error"] = str(e)
    
    return enriched


def enrich_payload(
    control,
    raw_data: Dict[str, Any],
    extraction_type: str,
    extraction_start_time: float,
    interaction_type: str,
    typing_metrics: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Enrich raw extraction data with comprehensive telemetry and metadata.
    This function combines logic from former `enrich_control_data` and `enrich_selection_data`.
    """
    if extraction_type == "selection":
        # Data comes from selection, remove text duplication
        base_data = {
            "Value": raw_data.get("text"),
            **{k: v for k, v in raw_data.items() if k != "text"}  # Remove duplicate text field
        }
    else: # 'full' or 'click'
        base_data = raw_data

    # Lightweight enrichment for non-selection interactions
    lightweight = interaction_type in {"typing", "mouse_click", "mouse_double_click", "keyboard_shortcut"}

    enriched = enrich_control_data(
        control,
        base_data,
        extraction_start_time,
        interaction_type,
        typing_metrics,
    )

    # Optionally trim heavy fields for lightweight mode
    if lightweight:
        # Remove heavy/secondary fields to reduce COM/processing overhead
        for k in ["text_formatting", "multi_selection", "aria"]:
            if k in enriched:
                enriched.pop(k, None)

    # Add selection-specific fields if they exist in raw_data
    if extraction_type == "selection":
        enriched["selection_range"] = raw_data.get("selection_range")

    # Attach the control object to allow downstream consumers to query attributes if needed
    try:
        enriched["__control__"] = control
    except Exception:
        pass
        
    return enriched


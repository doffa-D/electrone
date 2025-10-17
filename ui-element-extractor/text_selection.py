"""Text selection detection from UI controls."""

import uiautomation as auto
import threading
import time
import ctypes
from dataclasses import dataclass, field
from typing import Optional, Dict, List, Any, Tuple
from logger_setup import get_logger
from control_utils import safe_get_pattern

logger = get_logger(__name__)

# Constants
SELECTION_CACHE_TIMEOUT = 0.6  # increase cache timeout to reduce repeated UIA calls
MAX_REASONABLE_HEIGHT = 500  # Most text selections won't be taller than 500px
MAX_REASONABLE_WIDTH = 5000  # Most text selections won't be wider than 5000px
MIN_REASONABLE_SIZE = 1  # Must be at least 1px
NARROW_RECT_THRESHOLD = 12  # Threshold for narrow rectangle detection
MAX_PARENT_SEARCH_DEPTH = 5  # Maximum depth to search for parent controls
MAX_SELECTION_DEPTH = 5  # Maximum recursion depth for selection search


@dataclass
class SelectionState:
    """Centralized state for text selection operations."""
    current_selection: Optional[Dict[str, Any]] = None
    last_selection_time: float = 0.0
    lock: threading.Lock = field(default_factory=threading.Lock)
    
    def is_cache_valid(self) -> bool:
        """Check if cached selection is still valid."""
        current_time = time.time()
        return (
            self.current_selection is not None
            and current_time - self.last_selection_time < SELECTION_CACHE_TIMEOUT
            and self.current_selection.get('text', '').strip()
        )
    
    def update_selection(self, selection_data: Dict[str, Any]) -> None:
        """Update the cached selection data."""
        with self.lock:
            self.current_selection = selection_data
            self.last_selection_time = time.time()
    
    def get_cached_selection(self) -> Optional[Dict[str, Any]]:
        """Get cached selection if valid."""
        with self.lock:
            if self.is_cache_valid():
                return self.current_selection
            return None


# Global selection state
_selection_state = SelectionState()


class POINT(ctypes.Structure):
    """Windows POINT structure for cursor position."""
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]


def get_selected_text(control, max_depth: int = MAX_SELECTION_DEPTH) -> Tuple[Optional[Dict[str, Any]], Optional[Any]]:
    """
    Recursively search for selected text in a control and its children
    using TextPattern, which is the only reliable way to get selections.
    
    Args:
        control: UI control to search
        max_depth: Maximum recursion depth
    """
    if not control or max_depth <= 0:
        return None, None

    # Try to get selected text from the control itself
    text_pattern = safe_get_pattern(control, 'TextPattern')
    if not text_pattern:
        return _search_children_for_selection(control, max_depth)
    
    # Get selection ranges
    selection_ranges = _get_selection_ranges(text_pattern)
    if not selection_ranges:
        return _search_children_for_selection(control, max_depth)
    
    # Process the first selection range
    selection_range = selection_ranges[0]
    selected_text = _extract_selected_text(selection_range)
    if not selected_text:
        return _search_children_for_selection(control, max_depth)
    
    logger.debug(f"Selected text from TextPattern: '{selected_text}' (len={len(selected_text)})")
    
    if selected_text.strip():
        # Process selection data
        rectangles, bounding_box = _process_selection_rectangles(selection_range, control)
        selection_data = _build_selection_data(selected_text, control, rectangles, bounding_box)
        return selection_data, control
    else:
        logger.debug(
            f"No valid selected text found: '{selected_text}' (stripped: '{selected_text.strip() if selected_text else 'None'}')"
        )
        return None, None


def _get_selection_ranges(text_pattern) -> Optional[List[Any]]:
    """Get selection ranges from text pattern."""
    try:
        selection_ranges = text_pattern.GetSelection()
        if selection_ranges and len(selection_ranges) > 0:
            return selection_ranges
    except Exception as e:
        logger.debug(f"GetSelection() failed: {e}")
    return None


def _extract_selected_text(selection_range) -> Optional[str]:
    """Extract text from selection range."""
    try:
        return selection_range.GetText(-1)
    except Exception as e:
        logger.debug(f"GetText() failed: {e}")
    return None


def _search_children_for_selection(control, max_depth: int) -> Tuple[Optional[Dict[str, Any]], Optional[Any]]:
    """Search children controls for text selection."""
    try:
        for child in control.GetChildren():
            result = get_selected_text(child, max_depth - 1)
            if result and result[0]:
                return result
    except (AttributeError, Exception) as e:
        logger.debug(f"Error searching children for selection: {e}")
        return None, None
    return None, None


def _process_selection_rectangles(selection_range, control) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """Process selection rectangles and return rectangles list and bounding box."""
    rectangles = []
    bounding_box = None

    try:
        rects = selection_range.GetBoundingRectangles()
        if not rects:
            logger.warning(
                f"⚠️  No bounding rectangles returned for selection in control '{getattr(control, 'Name', 'Unknown')}'."
            )
            # Fallback to control.BoundingRectangle when UIA provides no selection rects
            try:
                br = getattr(control, 'BoundingRectangle', None)
                if br and all(hasattr(br, attr) for attr in ('left', 'top', 'right', 'bottom')):
                    width = (br.right - br.left) if hasattr(br, 'right') and hasattr(br, 'left') else None
                    height = (br.bottom - br.top) if hasattr(br, 'bottom') and hasattr(br, 'top') else None
                    if None not in (width, height):
                        fallback_rect = {
                            "left": br.left,
                            "top": br.top,
                            "right": br.right,
                            "bottom": br.bottom,
                            "width": width if callable(getattr(br, 'width', None)) is False else br.width(),
                            "height": height if callable(getattr(br, 'height', None)) is False else br.height(),
                        }
                        rectangles = [fallback_rect]
                        bounding_box = {
                            "left": fallback_rect["left"],
                            "top": fallback_rect["top"],
                            "right": fallback_rect["right"],
                            "bottom": fallback_rect["bottom"],
                            "width": fallback_rect["width"],
                            "height": fallback_rect["height"],
                        }
                        return rectangles, bounding_box
            except Exception as e:
                logger.debug(f"Fallback to BoundingRectangle failed: {e}")
            return rectangles, bounding_box

        # Log mouse position for debugging
        _log_mouse_position(control, len(rects))

        # Process and validate rectangles
        rectangles = _validate_and_process_rectangles(rects)

        if rectangles:
            bounding_box = _calculate_bounding_box(rectangles)

            # Handle narrow rectangles with fallback width
            rectangles, bounding_box = _handle_narrow_rectangles(rectangles, bounding_box, control)

    except Exception as e:
        logger.warning(f"⚠️  Error getting bounding rectangles for selection: {e}")

    return rectangles, bounding_box


def _log_mouse_position(control, rect_count: int) -> None:
    """Log mouse position for debugging purposes."""
    try:
        pt = POINT()
        ctypes.windll.user32.GetCursorPos(ctypes.byref(pt))
        mouse_x, mouse_y = pt.x, pt.y
        logger.debug(
            f"🔍 Selection rectangles ({rect_count}) for control '{getattr(control, 'Name', 'Unknown')}' (Mouse at: {mouse_x}, {mouse_y})"
        )
    except Exception:
        logger.debug(
            f"🔍 Selection rectangles ({rect_count}) for control '{getattr(control, 'Name', 'Unknown')}'"
        )


def _validate_and_process_rectangles(rects) -> List[Dict[str, Any]]:
    """Validate and process rectangle data."""
    rectangles = []

    for rect in rects:
        left = getattr(rect, "left", None)
        top = getattr(rect, "top", None)
        right = getattr(rect, "right", None)
        bottom = getattr(rect, "bottom", None)

        if None in (left, top, right, bottom):
            continue

        width = right - left
        height = bottom - top

        # Filter out unreasonable rectangles
        if _is_rectangle_valid(width, height, left, top, right, bottom):
            rectangles.append(
                {
                    "left": left,
                    "top": top,
                    "right": right,
                    "bottom": bottom,
                    "width": width,
                    "height": height,
                }
            )
            logger.debug(
                f"   • Rect -> left={left}, top={top}, right={right}, bottom={bottom}, width={width}, height={height}"
            )
        else:
            logger.warning(
                f"   ⚠️  Skipping bad rect (w={width}, h={height}): left={left}, top={top}, right={right}, bottom={bottom}"
            )

    return rectangles


def _is_rectangle_valid(width: int, height: int, left: int, top: int, right: int, bottom: int) -> bool:
    """Check if rectangle dimensions are reasonable."""
    return (
        width >= MIN_REASONABLE_SIZE
        and height >= MIN_REASONABLE_SIZE
        and width <= MAX_REASONABLE_WIDTH
        and height <= MAX_REASONABLE_HEIGHT
    )


def _calculate_bounding_box(rectangles: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Calculate overall bounding box from rectangles."""
    if not rectangles:
        return None

    min_left = min(rect["left"] for rect in rectangles)
    min_top = min(rect["top"] for rect in rectangles)
    max_right = max(rect["right"] for rect in rectangles)
    max_bottom = max(rect["bottom"] for rect in rectangles)

    bounding_box = {
        "left": min_left,
        "top": min_top,
        "right": max_right,
        "bottom": max_bottom,
        "width": max_right - min_left,
        "height": max_bottom - min_top,
    }

    logger.debug(
        f"   ⇒ Combined bounding box: left={bounding_box['left']}, top={bounding_box['top']}, "
        f"right={bounding_box['right']}, bottom={bounding_box['bottom']}, "
        f"width={bounding_box['width']}, height={bounding_box['height']}"
    )

    return bounding_box


def _handle_narrow_rectangles(
    rectangles: List[Dict[str, Any]],
    bounding_box: Optional[Dict[str, Any]],
    control,
) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """Handle narrow rectangles by expanding to parent control width."""
    if not rectangles or not bounding_box:
        return rectangles, bounding_box

    widths = [rect["width"] for rect in rectangles]
    max_width = max(widths) if widths else 0

    if max_width <= NARROW_RECT_THRESHOLD:
        fallback_left, fallback_right = _find_fallback_width(control)

        if fallback_left is not None and fallback_right is not None:
            fallback_width = fallback_right - fallback_left
            logger.info(
                f"ℹ️  UIA returned narrow rectangles (≤{NARROW_RECT_THRESHOLD}px). "
                f"Expanding to fallback width {fallback_width}px using ancestor control."
            )

            # Update rectangles with fallback width
            for rect in rectangles:
                rect["left"] = fallback_left
                rect["right"] = fallback_right
                rect["width"] = fallback_width

            # Update bounding box
            bounding_box = {
                "left": fallback_left,
                "top": bounding_box["top"],
                "right": fallback_right,
                "bottom": bounding_box["bottom"],
                "width": fallback_width,
                "height": bounding_box["height"],
            }

    return rectangles, bounding_box


def _find_fallback_width(control) -> Tuple[Optional[int], Optional[int]]:
    """Find fallback width from parent controls."""
    candidate = control

    for _ in range(min(MAX_PARENT_SEARCH_DEPTH, 3)):
        if not candidate:
            break

        try:
            cand_rect = getattr(candidate, "BoundingRectangle", None)
            if cand_rect:
                left = getattr(cand_rect, "left", None)
                right = getattr(cand_rect, "right", None)
                width_method = getattr(cand_rect, "width", None)
                width_val = None

                if callable(width_method):
                    try:
                        width_val = width_method()
                    except Exception as e:
                        logger.debug(f"Error getting width from method: {e}")
                        width_val = None

                if width_val is None and None not in (left, right):
                    width_val = right - left

                if None not in (left, width_val) and width_val > NARROW_RECT_THRESHOLD:
                    return left, left + width_val

            candidate = candidate.GetParentControl()
        except Exception as e:
            logger.debug(f"Error searching parent controls: {e}")
            break

    return None, None


def _build_selection_data(
    selected_text: str,
    control,
    rectangles: List[Dict[str, Any]],
    bounding_box: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Build the final selection data structure."""
    # Get selection edge rectangles
    selection_edges = None
    if rectangles and len(rectangles) > 0:
        selection_edges = {
            "start_edge": rectangles[0],
            "end_edge": rectangles[-1],
        }
    
    selection_data = {
        'text': selected_text.strip(),
        'control_name': getattr(control, 'Name', 'Unknown'),
        'control_type': getattr(control, 'ControlTypeName', 'Unknown'),
        'process_id': getattr(control, 'ProcessId', 'Unknown'),
        'automation_id': getattr(control, 'AutomationId', 'Unknown'),
        'class_name': getattr(control, 'ClassName', 'Unknown'),
        'selection_method': 'TextPattern',
        'rectangles': rectangles,
        'bounding_box': bounding_box,
        'selection_edges': selection_edges,
        'selection_range': {
            'start': None,  # Could be implemented with CompareEndpoints if needed
            'end': None
        },
        'replacement_scope': 'selection',  # Replace only selected text
        'element_reference_id': id(control),  # Python object ID for reference
    }
    
    logger.debug(
        f"Final selection_data: text='{selection_data['text']}' (len={len(selection_data['text'])})"
    )
    return selection_data


def find_control_with_selection() -> Tuple[Optional[Dict[str, Any]], Optional[Any]]:
    """
    Finds a control with selected text using multiple strategies.
    1. Check the currently focused control.
    2. Check the control directly under the mouse cursor.
    """
    # Strategy 1: Check the focused control and its descendants
    focused_control = _get_focused_control()
    if focused_control:
        selection_data, control = get_selected_text(focused_control)
        if selection_data:
            _selection_state.update_selection(selection_data)
            return selection_data, focused_control

    # Strategy 2: Check the control under the cursor and its descendants
    cursor_control = _get_cursor_control()
    if cursor_control and not _controls_are_same(focused_control, cursor_control):
        selection_data, control = get_selected_text(cursor_control)
        if selection_data:
            _selection_state.update_selection(selection_data)
            return selection_data, cursor_control

    return None, None


def _get_focused_control():
    """Get focused control with error handling."""
    try:
        return auto.GetFocusedControl()
    except Exception as e:
        logger.debug(f"Error getting focused control: {e}")
        return None


def _get_cursor_control():
    """Get control under cursor with error handling."""
    try:
        return auto.ControlFromCursor()
    except Exception as e:
        logger.debug(f"Error getting cursor control: {e}")
        return None


def _controls_are_same(control1, control2) -> bool:
    """Check if two controls are the same with error handling."""
    if not control1 or not control2:
        return False
    try:
        return auto.ControlsAreSame(control1, control2)
    except Exception as e:
        logger.debug(f"Error comparing controls: {e}")
        return False


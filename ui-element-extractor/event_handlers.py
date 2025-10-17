"""Mouse and keyboard event handlers with optimized state management."""

import time
import threading
from collections import deque
from typing import Optional, Dict, Any, Set
from dataclasses import dataclass, field
from pynput import keyboard
from config import MOUSE_DRAG_THRESHOLD, MOUSE_DRAG_DISTANCE, DOUBLE_CLICK_THRESHOLD
from text_selection import find_control_with_selection
from logger_setup import get_logger
import text_selection  # For module-level access
from control_utils import get_target_control
import uiautomation as auto
import comtypes

# Optional global hotkey library (more reliable Ctrl+A detection)
try:
    import keyboard as kb
except Exception:
    kb = None

logger = get_logger(__name__)

# ============================================================================
# CENTRALIZED EVENT STATE MANAGEMENT
# ============================================================================

@dataclass
class MouseState:
    """Centralized mouse event state."""
    pressed: bool = False
    press_time: float = 0.0
    press_x: int = 0
    press_y: int = 0
    last_click_time: float = 0.0
    click_timer: Optional[threading.Timer] = None

@dataclass
class KeyboardState:
    """Centralized keyboard event state."""
    pressed_keys: Set = field(default_factory=set)
    last_shortcut_time: float = 0.0

@dataclass
class TypingMetrics:
    """Centralized typing metrics tracking."""
    session_start: Optional[float] = None
    events: deque = field(default_factory=lambda: deque(maxlen=100))
    last_key_time: float = 0.0
    lock: threading.Lock = field(default_factory=threading.Lock)

# Global state instances
mouse_state = MouseState()
keyboard_state = KeyboardState()
typing_metrics = TypingMetrics()


# ============================================================================
# TYPING METRICS MANAGEMENT
# ============================================================================

def get_typing_metrics() -> Optional[Dict[str, Any]]:
    """Calculate typing metrics from recent typing events."""
    with typing_metrics.lock:
        if len(typing_metrics.events) < 2:
            return None
        
        intervals = [
            typing_metrics.events[i] - typing_metrics.events[i-1]
            for i in range(1, len(typing_metrics.events))
        ]
        
        if not intervals:
            return None
        
        avg_interval = sum(intervals) / len(intervals)
        wpm = (60.0 / (avg_interval * 5)) if avg_interval > 0 else 0
        
        return {
            "average_keystroke_interval_ms": round(avg_interval * 1000, 2),
            "estimated_wpm": round(wpm, 1),
            "keystroke_count": len(typing_metrics.events),
            "session_duration_seconds": round(
                time.time() - typing_metrics.session_start, 2
            ) if typing_metrics.session_start else 0,
        }

def track_typing_event():
    """Track a typing event for metrics with optimized session management."""
    with typing_metrics.lock:
        current_time = time.time()
        
        # Start new session if idle for more than 5 seconds
        if (typing_metrics.session_start is None or 
            (current_time - typing_metrics.last_key_time) > 5.0):
            typing_metrics.session_start = current_time
            typing_metrics.events.clear()
        
        typing_metrics.events.append(current_time)
        typing_metrics.last_key_time = current_time

# ============================================================================
# EVENT PROCESSORS (OPTIMIZED)
# ============================================================================

class MouseEventProcessor:
    """Optimized mouse event processing with consolidated logic."""
    
    def __init__(self, click_queue, com_context, unified_extractor):
        self.click_queue = click_queue
        self.com_context = com_context
        self.unified_extractor = unified_extractor
    
    def process_drag_event(self, x: int, y: int) -> None:
        """Process mouse drag event with selection detection."""
        # SMART SOLUTION: Schedule processing after drag ends to prevent mouse lag
        logger.debug("Mouse drag detected: scheduling post-drag processing")
        
        # Cancel any existing timer
        if hasattr(self, '_drag_timer') and self._drag_timer:
            self._drag_timer.cancel()
        
        # Schedule processing after drag likely ends (500ms delay)
        import threading
        self._drag_timer = threading.Timer(0.5, self._process_drag_after_delay, args=[x, y])
        self._drag_timer.daemon = True
        self._drag_timer.start()
        return
    
    def _process_drag_after_delay(self, x: int, y: int) -> None:
        """Process drag event after delay to avoid mouse lag."""
        logger.debug("Processing drag event after delay")
        
        # FORCE-STOP: Start new extraction and cancel any ongoing ones
        import main
        extraction_id = main.start_new_extraction()
        
        try:
            with self.com_context():
                selection_data, control = find_control_with_selection()
                logger.debug(f"Delayed drag check: data={bool(selection_data)}, control={bool(control)}")
                
                # FORCE-STOP: Check if cancelled before processing
                if main.is_extraction_cancelled(extraction_id):
                    logger.debug(f"🛑 FORCE-STOP: Drag extraction {extraction_id} cancelled before processing")
                    return
                
                if control and selection_data:
                    
                    payload = self.unified_extractor(
                        control, x=x, y=y, prefer_selection=True,
                        detection_context="mouse_drag", extraction_id=extraction_id
                    )
                    
                    if payload and payload.get("content", {}).get("text", "").strip():
                        import main
                        main.update_global_payload("mouse_drag", payload)
                        
                        # Update selection state
                        selection_data = {
                            "text": payload.get("content", {}).get("text")
                        }
                        text_selection._selection_state.update_selection(selection_data)
                        logger.debug("Delayed drag processing completed successfully")
                    else:
                        logger.debug("Delayed drag: no text found in payload")
                else:
                    logger.debug("Delayed drag: no control or selection found")
        except Exception as e:
            logger.debug(f"Delayed drag processing error: {e}")
    
    def process_double_click_event(self, x: int, y: int) -> None:
        """Process double-click event with fallback logic."""
        logger.debug(f"Double-click detected at ({x}, {y})")
        
        # Cancel pending single-click timer
        if mouse_state.click_timer:
            logger.debug("Cancelling pending single-click timer for double-click")
            mouse_state.click_timer.cancel()
            mouse_state.click_timer = None
        
        time.sleep(0.05)  # Allow selection to be established
        try:
            with self.com_context():
                # For double-clicks, get control directly without editable filtering
                try:
                    control = auto.ControlFromCursor()
                except comtypes.COMError as e:
                    logger.debug(f"Error getting control from cursor: {e}")
                    control = None
                
                if control:
                    logger.debug(f"Double-click target control: {getattr(control, 'ControlTypeName', 'Unknown')} (bypassing editable check)")
                    payload = self.unified_extractor(
                        control, x=x, y=y, prefer_selection=True,
                        detection_context="mouse_double_click", bypass_throttle=True
                    )
                    
                    if payload:
                        has_text = payload.get("content", {}).get("text", "").strip()
                        is_editable = payload.get("event", {}).get("ui", {}).get("control", {}).get("editable", False)
                        
                        if has_text:
                            # Standard double-click with text selection
                            logger.debug(f"Double-click extracted text: '{has_text}' (len={len(has_text)})")
                            import main
                            main.update_global_payload("mouse_double_click", payload)
                            # Update selection state
                            selection_data = {
                                "text": payload.get("content", {}).get("text")
                            }
                            text_selection._selection_state.update_selection(selection_data)
                        elif is_editable:
                            # Double-click on empty editable field, fall back to single click
                            logger.debug("Double-click on empty editable element. Falling back to single-click.")
                            self.click_queue.put({
                                "x": x, "y": y, "time": time.perf_counter(), 
                                "bypass_throttle": True
                            })
                        else:
                            logger.debug("Double-click on non-editable element with no text selection, ignoring.")
                    else:
                        logger.debug("Double-click detected but no payload could be extracted.")
                else:
                    logger.debug("Double-click detected but no target control was found.")
        except Exception as e:
            logger.error(f"Error during double-click selection extraction: {e}")
        
        # FIXED: Don't reset last_click_time to preserve temporal context for subsequent clicks
        logger.debug(f"Double-click processing complete. Preserving last_click_time={mouse_state.last_click_time}")
    
    def process_single_click_event(self, x: int, y: int) -> None:
        """Process delayed single-click event."""
        logger.debug(f"Scheduling single-click timer for ({x}, {y}) with {DOUBLE_CLICK_THRESHOLD}s delay")
        
        def delayed_single_click():
            logger.debug(f"Processing delayed single-click at ({x}, {y})")
            self.click_queue.put({
                "x": x, "y": y, "time": time.perf_counter(), 
                "bypass_throttle": True  # User-initiated clicks should bypass throttling
            })
            mouse_state.click_timer = None
            logger.debug("Single-click timer cleared after processing")
        
        # Cancel any existing timer before starting new one
        if mouse_state.click_timer:
            logger.debug("Cancelling existing single-click timer")
            mouse_state.click_timer.cancel()
        
        mouse_state.click_timer = threading.Timer(DOUBLE_CLICK_THRESHOLD, delayed_single_click)
        mouse_state.click_timer.daemon = True
        mouse_state.click_timer.start()
        logger.debug(f"Single-click timer started with {DOUBLE_CLICK_THRESHOLD}s delay")

class KeyboardEventProcessor:
    """Optimized keyboard event processing with consolidated logic."""
    
    def __init__(self, com_context, unified_extractor):
        self.com_context = com_context
        self.unified_extractor = unified_extractor
    
    def process_shortcut_event(self, key_char: str) -> None:
        """Process keyboard shortcut with throttling and selection detection."""
        current_time = time.time()
        
        logger.debug(f"Shortcut detected: Ctrl+{key_char}")
        
        # FORCE-STOP: Start new extraction and cancel any ongoing ones
        import main
        extraction_id = main.start_new_extraction()
        
        time.sleep(0.05)  # Delay for OS to process the selection
        
        try:
            with self.com_context():
                # FORCE-STOP: Check if cancelled before processing
                if main.is_extraction_cancelled(extraction_id):
                    logger.debug(f"🛑 FORCE-STOP: Shortcut extraction {extraction_id} cancelled before processing")
                    return
                
                selection_data, control = find_control_with_selection()
                if control:
                    payload = self.unified_extractor(
                        control, prefer_selection=True,
                        detection_context="keyboard_shortcut", extraction_id=extraction_id
                    )
                    
                    if payload is None:
                        logger.debug("Skipped shortcut extraction due to throttling")
                        return
                    
                    if payload and payload.get("content", {}).get("text"):
                        import main
                        main.update_global_payload("keyboard_selection", payload)
                        
                        # Update selection state
                        text_content = payload.get("content", {}).get("text")
                        if text_content:
                            selection_data = {"text": text_content}
                            text_selection._selection_state.update_selection(selection_data)
        except Exception as e:
            logger.error(f"Error during keyboard selection extraction: {e}")

def create_mouse_click_handler(click_queue, unused_param, com_context, unified_extractor):
    """Create optimized mouse click handler with consolidated logic."""
    processor = MouseEventProcessor(click_queue, com_context, unified_extractor)
    
    def on_click(x: int, y: int, button, pressed: bool):
        """Optimized callback for mouse clicks with centralized state management."""
        if pressed:
            # Mouse button pressed - start tracking for potential drag selection
            logger.debug(f"Mouse pressed at ({x}, {y})")
            mouse_state.pressed = True
            mouse_state.press_time = time.time()
            mouse_state.press_x = x
            mouse_state.press_y = y
        else:
            # Mouse button released - check if it was a drag, double-click, or single-click
            logger.debug(f"Mouse released at ({x}, {y})")
            if mouse_state.pressed:
                press_duration = time.time() - mouse_state.press_time
                distance = ((x - mouse_state.press_x) ** 2 + (y - mouse_state.press_y) ** 2) ** 0.5

                # Check if this was a drag operation
                if (press_duration >= MOUSE_DRAG_THRESHOLD and 
                    distance >= MOUSE_DRAG_DISTANCE):
                    logger.debug(f"Mouse drag detected: duration={press_duration:.3f}s, distance={distance:.1f}px")
                    processor.process_drag_event(x, y)
                else:
                    # It's a click, not a drag - distinguish between single and double-click
                    current_time = time.time()
                    time_since_last = current_time - mouse_state.last_click_time
                    logger.debug(f"Click detected: time_since_last={time_since_last:.3f}s, threshold={DOUBLE_CLICK_THRESHOLD}s")
                    
                    if time_since_last <= DOUBLE_CLICK_THRESHOLD:
                        # This is a double-click
                        logger.debug(f"Double-click detected: {time_since_last:.3f}s <= {DOUBLE_CLICK_THRESHOLD}s")
                        processor.process_double_click_event(x, y)
                    else:
                        # This is a single-click - delay processing to see if it becomes double-click
                        logger.debug(f"Single-click detected: {time_since_last:.3f}s > {DOUBLE_CLICK_THRESHOLD}s")
                        processor.process_single_click_event(x, y)

                    mouse_state.last_click_time = current_time
                    logger.debug(f"Updated last_click_time={mouse_state.last_click_time}")
                        
            mouse_state.pressed = False
    
    return on_click


def create_keyboard_press_handler(schedule_word_update_func, schedule_trailing_word_update_func, 
                                   schedule_scroll_poll_func, unused_param, com_context, unified_extractor):
    """Create optimized keyboard press handler with consolidated logic."""
    processor = KeyboardEventProcessor(com_context, unified_extractor)
    
    def on_press(key):
        """Optimized callback for keyboard presses with centralized state management."""
        # Add the key to the set of pressed keys
        keyboard_state.pressed_keys.add(key)

        # Check for shortcuts like Ctrl+A or Ctrl+C
        is_ctrl_pressed = any(
            k in keyboard_state.pressed_keys 
            for k in [keyboard.Key.ctrl_l, keyboard.Key.ctrl_r]
        )

        if is_ctrl_pressed and hasattr(key, 'char') and key.char in ('a', 'c'):
            processor.process_shortcut_event(key.char)

        # Immediate word-complete emission when space is typed
        try:
            if key == keyboard.Key.space or (hasattr(key, 'char') and key.char == ' '):
                import main
                main.handle_stop_typing()
        except Exception:
            pass

        # Track typing event for metrics
        track_typing_event()

        # Existing functionality for active control updates
        schedule_word_update_func()
        schedule_trailing_word_update_func()
        schedule_scroll_poll_func()
    
    return on_press


def create_keyboard_release_handler():
    """Create optimized keyboard release handler."""
    def on_release(key):
        """Callback for keyboard releases to update the pressed_keys set."""
        keyboard_state.pressed_keys.discard(key)  # Use discard to avoid KeyError
    return on_release

# ============================================================================
# CTRL+A HOTKEY MANAGEMENT
# ============================================================================

class CtrlAHotkeyProcessor:
    """Optimized Ctrl+A hotkey processing with clipboard fallback."""
    
    def __init__(self, com_context, unified_extractor):
        self.com_context = com_context
        self.unified_extractor = unified_extractor
    
    def process_ctrl_a_event(self) -> None:
        """Process Ctrl+A hotkey with UIA and clipboard fallback."""
        try:
            # Allow OS to apply selection first
            time.sleep(0.03)
            with self.com_context():
                # Prefer selection via UIA
                selection_data, control = find_control_with_selection()
                if not control:
                    try:
                        import uiautomation as auto
                        control = auto.GetFocusedControl()
                    except Exception:
                        control = None

                payload = None
                if control:
                    payload = self.unified_extractor(
                        control, prefer_selection=True,
                        detection_context="keyboard_ctrl_a", bypass_throttle=True
                    )

                # If UIA returned no text, fallback to clipboard copy
                text_value = payload.get("content", {}).get("text", "").strip() if payload else ""
                if not text_value:
                    clip_text = self._get_clipboard_fallback()
                    if clip_text.strip():
                        if not payload:
                            # Create proper payload structure for clipboard fallback
                            payload = self.unified_extractor(
                                control, prefer_selection=False,
                                detection_context="keyboard_ctrl_a", bypass_throttle=True
                            )
                            if not payload:
                                payload = {
                                    "event": {"type": "keyboard_ctrl_a"},
                                    "content": {}
                                }
                        # Update text content and trigger word box generation
                        payload.setdefault("content", {})["text"] = clip_text
                        
                        # Generate word boxes for clipboard text if we have a control
                        if control:
                            import main
                            payload_builder = main.PayloadBuilder()
                            payload_builder.add_word_boxes(payload, control, "keyboard_ctrl_a")

                if payload:
                    import main
                    # Force-send even if unchanged when coming from explicit Ctrl+A
                    main.update_global_payload("keyboard_selection", payload)
        except Exception as e:
            logger.error(f"Error in Ctrl+A hotkey handler: {e}")
    
    def _get_clipboard_fallback(self) -> str:
        """Get text via clipboard fallback method."""
        try:
            if kb:
                kb.press_and_release('ctrl+c')
                time.sleep(0.08)
            import pyperclip
            return pyperclip.paste() or ""
        except Exception as e:
            logger.debug(f"Clipboard fallback failed: {e}")
            return ""

def start_ctrl_a_hotkey(com_context, unified_extractor) -> Optional[bool]:
    """Register a global Ctrl+A hotkey with optimized processing."""
    if kb is None:
        logger.debug("keyboard hotkey library not available; skipping Ctrl+A hotkey registration")
        return None

    processor = CtrlAHotkeyProcessor(com_context, unified_extractor)

    try:
        kb.add_hotkey('ctrl+a', processor.process_ctrl_a_event, 
                     suppress=False, trigger_on_release=False)
        logger.debug("Ctrl+A hotkey registered")
        return True
    except Exception as e:
        logger.debug(f"Failed to register Ctrl+A hotkey: {e}")
        return None





"""Text insertion back into UI elements."""

import uiautomation as auto
import time
import pyperclip
from logger_setup import get_logger

logger = get_logger(__name__)


def safe_get_pattern(control, pattern_name):
    """Safely get a UI Automation pattern with availability checking."""
    getter_name = f"Get{pattern_name}"
    if not hasattr(control, getter_name):
        return None
    try:
        # Try PropertyId-based availability if present
        prop_name = f"Is{pattern_name}AvailableProperty"
        if hasattr(auto.PropertyId, prop_name):
            prop_id = getattr(auto.PropertyId, prop_name)
            if control.GetPropertyValue(prop_id):
                return getattr(control, getter_name)()
    except Exception:
        pass
    # Fallback to direct call
    try:
        return getattr(control, getter_name)()
    except Exception:
        return None


def insert_text_via_value_pattern(element, text):
    """Insert text using ValuePattern.SetValue()."""
    try:
        logger.debug("Attempting ValuePattern insertion...")
        value_pattern = safe_get_pattern(element, 'ValuePattern')
        if value_pattern:
            value_pattern.SetValue(text)
            logger.info(f"Text inserted via ValuePattern: '{text[:50]}...'")
            return True
        else:
            logger.debug("ValuePattern not available")
    except Exception as e:
        logger.debug(f"ValuePattern insertion failed: {e}")
    return False


def insert_text_via_clipboard(element, text, range_start=None, range_end=None):
    """Insert text using clipboard paste."""
    try:
        logger.debug("Attempting clipboard insertion...")
        # Focus the element first
        try:
            element.SetFocus()
            time.sleep(0.1)
        except Exception as e:
            logger.debug(f"Could not set focus: {e}")
        
        # Select existing text using Ctrl+A (simpler, more reliable)
        try:
            import pyautogui
            pyautogui.hotkey('ctrl', 'a')
            time.sleep(0.1)
        except Exception as e:
            logger.debug(f"Could not select all: {e}")
        
        # Save current clipboard content
        old_clipboard = None
        try:
            old_clipboard = pyperclip.paste()
        except Exception:
            pass
        
        # Copy text to clipboard
        pyperclip.copy(text)
        time.sleep(0.05)
        
        # Paste using Ctrl+V
        import pyautogui
        pyautogui.hotkey('ctrl', 'v')
        time.sleep(0.1)
        
        # Restore old clipboard
        if old_clipboard is not None:
            try:
                pyperclip.copy(old_clipboard)
            except Exception:
                pass
        
        logger.info(f"Text inserted via clipboard: '{text[:50]}...'")
        return True
        
    except Exception as e:
        logger.error(f"Clipboard insertion failed: {e}")
    return False


def insert_text_via_keyboard(element, text, range_start=None, range_end=None):
    """Insert text using keyboard simulation (last resort)."""
    try:
        logger.debug("Attempting keyboard insertion...")
        import pyautogui
        
        # Focus the element
        try:
            element.SetFocus()
            time.sleep(0.1)
        except Exception as e:
            logger.debug(f"Could not set focus: {e}")
        
        # Select all existing text
        pyautogui.hotkey('ctrl', 'a')
        time.sleep(0.1)
        
        # Delete current selection
        pyautogui.press('delete')
        time.sleep(0.05)
        
        # Type text character by character
        pyautogui.write(text, interval=0.01)
        time.sleep(0.1)
        
        logger.info(f"Text inserted via keyboard: '{text[:50]}...'")
        return True
        
    except Exception as e:
        logger.error(f"Keyboard insertion failed: {e}")
    return False


def verify_text_inserted(element, expected_text):
    """Verify text was actually inserted by reading it back."""
    try:
        # Try ValuePattern
        value_pattern = safe_get_pattern(element, 'ValuePattern')
        if value_pattern:
            actual_text = value_pattern.Value
            return actual_text == expected_text
        
        # Try TextPattern
        text_pattern = safe_get_pattern(element, 'TextPattern')
        if text_pattern:
            document_range = text_pattern.DocumentRange
            if document_range:
                actual_text = document_range.GetText(-1)
                return actual_text == expected_text
    except Exception as e:
        logger.debug(f"Could not verify text: {e}")
    return False


def insert_corrected_text(
    element,
    corrected_text: str,
    range_start: int = 0,
    range_end: int = None,
    strategy: str = "auto"
) -> dict:
    """
    Insert corrected text back into UI element.
    
    Args:
        element: UI Automation element object
        corrected_text: Grammar-corrected text
        range_start: Character offset to start replacement
        range_end: Character offset to end replacement
        strategy: Text insertion method ("auto", "value_pattern", "clipboard", "keyboard")
        
    Returns:
        Dict with success status and method used
    """
    start_time = time.perf_counter()
    
    if not element:
        logger.error("No element provided for text insertion")
        return {"success": False, "method": None, "duration": 0, "error": "No element"}
    
    if not corrected_text:
        logger.error("No text provided for insertion")
        return {"success": False, "method": None, "duration": 0, "error": "No text"}
    
    # Validate element is still valid
    try:
        _ = element.Name
    except Exception as e:
        logger.error(f"Element is no longer valid: {e}")
        return {"success": False, "method": None, "duration": 0, "error": "Invalid element"}
    
    # Get application info to skip ValuePattern for Chrome/Electron apps
    skip_value_pattern = False
    try:
        process_id = element.ProcessId
        import psutil
        process = psutil.Process(process_id)
        exe_name = process.name().lower()
        # Skip ValuePattern for Chrome-based apps (unreliable)
        if any(app in exe_name for app in ['chrome', 'cursor', 'code', 'electron']):
            skip_value_pattern = True
            logger.debug(f"Skipping ValuePattern for {exe_name} (Chrome-based)")
    except Exception:
        pass
    
    success = False
    method_used = None
    
    # Strategy selection
    if strategy == "auto":
        # Try strategies in order, with verification
        
        # 1. Try ValuePattern (fastest, but skip for Chrome-based apps)
        if not skip_value_pattern and range_start == 0 and (range_end is None or range_end >= len(corrected_text)):
            success = insert_text_via_value_pattern(element, corrected_text)
            if success:
                # Verify it actually worked
                if verify_text_inserted(element, corrected_text):
                    method_used = "ValuePattern"
                else:
                    logger.debug("ValuePattern reported success but verification failed")
                    success = False
        
        # 2. Try Clipboard (most compatible)
        if not success:
            success = insert_text_via_clipboard(element, corrected_text, range_start, range_end)
            if success:
                method_used = "Clipboard"
        
        # 3. Try Keyboard simulation (last resort)
        if not success:
            success = insert_text_via_keyboard(element, corrected_text, range_start, range_end)
            if success:
                method_used = "Keyboard"
    
    elif strategy == "value_pattern":
        success = insert_text_via_value_pattern(element, corrected_text)
        method_used = "ValuePattern" if success else None
    
    elif strategy == "clipboard":
        success = insert_text_via_clipboard(element, corrected_text, range_start, range_end)
        method_used = "Clipboard" if success else None
    
    elif strategy == "keyboard":
        success = insert_text_via_keyboard(element, corrected_text, range_start, range_end)
        method_used = "Keyboard" if success else None
    
    duration = time.perf_counter() - start_time
    
    result = {
        "success": success,
        "method": method_used,
        "duration": duration,
        "error": None if success else "All strategies failed"
    }
    
    if success:
        logger.info(f"Text insertion successful via {method_used} in {duration:.4f}s")
    else:
        logger.error(f"Text insertion failed after trying all strategies")
    
    return result


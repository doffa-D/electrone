"""Utilities for working with UI Automation controls."""

import uiautomation as auto
import comtypes
import time
from logger_setup import get_logger
from config import GEOMETRY_MIN_SIZE

logger = get_logger(__name__)

def safe_get_pattern(control, pattern_name):
    """Safely get a UI Automation pattern with proper availability checking."""
    if not hasattr(control, f'Get{pattern_name}'):
        return None
    
    try:
        # Check if pattern is available using PropertyId
        property_name = f'Is{pattern_name}AvailableProperty'
        if hasattr(auto.PropertyId, property_name):
            property_id = getattr(auto.PropertyId, property_name)
            is_available = control.GetPropertyValue(property_id)
            if is_available:
                pattern_method = getattr(control, f'Get{pattern_name}')
                return pattern_method()
    except Exception:
        pass
    
    # Fallback: try to get pattern directly
    try:
        pattern_method = getattr(control, f'Get{pattern_name}')
        return pattern_method()
    except (comtypes.COMError, AttributeError) as e:
        logger.debug(f"Error: {e}")
        return None


def get_focused_control():
    """Return the currently focused control (may be non-editable)."""
    try:
        return auto.GetFocusedControl()
    except Exception as e:
        logger.debug(f"Error getting focused control: {e}")
        return None


def get_focused_editable_control():
    """Return the currently focused control if it is editable; otherwise None."""
    try:
        focused = auto.GetFocusedControl()
    except Exception as e:
        logger.debug(f"Error getting focused control: {e}")
        return None

    try:
        from editability_detection import EditabilityAnalyzer
        if focused and EditabilityAnalyzer.is_control_editable(focused):
            return focused

        def search_children_recursive(parent_control, depth=0, max_depth=3):
            if depth > max_depth or not parent_control:
                return None
            try:
                for child in parent_control.GetChildren():
                    try:
                        if EditabilityAnalyzer.is_control_editable(child):
                            return child
                        ctype = getattr(child, 'ControlTypeName', '')
                        if ctype in ["GroupControl", "PaneControl", "DocumentControl"]:
                            found = search_children_recursive(child, depth + 1, max_depth)
                            if found:
                                return found
                    except Exception:
                        continue
            except Exception:
                return None
            return None

        descendant = search_children_recursive(focused)
        if descendant:
            return descendant

        parent = focused
        for _ in range(3):
            try:
                parent = parent.GetParentControl()
                if not parent:
                    break
                if is_control_editable(parent):
                    return parent
                candidate = search_children_recursive(parent, depth=0, max_depth=2)
                if candidate:
                    return candidate
            except Exception:
                break
    except Exception as e:
        logger.debug(f"Error checking focused control editability: {e}")
    return None


def get_editability_diagnostics(control):
    """Return a dict with detailed editability diagnostics for a control."""
    info = {
        "type": None,
        "value_available": False,
        "value_writable": False,
        "text_available": False,
        "text_readonly": None,
        "selection_count": None,
        "aria_role": None,
        "aria_readonly": None,
        "focusable": None,
        "has_focus": None,
        "hard_negative": False,
        "editable": False,
        "proof": "no_proof",
    }
    if not control:
        return info

    try:
        info["type"] = getattr(control, 'ControlTypeName', None)
    except Exception:
        pass

    # Hard negatives
    if info["type"] in [
        "HyperlinkControl", "ButtonControl", "TextControl", "TitleBarControl",
        "MenuItemControl", "CheckBoxControl", "RadioButtonControl",
        "ListItemControl", "TreeItemControl",
    ]:
        info["hard_negative"] = True

    # ValuePattern with focus proof
    try:
        if hasattr(control, 'GetValuePattern'):
            avail = control.GetPropertyValue(auto.PropertyId.IsValuePatternAvailableProperty)
            info["value_available"] = bool(avail)
            if avail:
                vp = safe_get_pattern(control, 'ValuePattern')
                info["value_writable"] = bool(vp and getattr(vp, 'IsReadOnly', True) is False)
                if info["value_writable"]:
                    try:
                        info["focusable"] = getattr(control, 'IsKeyboardFocusable', None)
                    except Exception:
                        info["focusable"] = None
                    focused_ok = try_focus_control(control) if info.get("focusable") else False
                    try:
                        info["has_focus"] = getattr(control, 'HasKeyboardFocus', None)
                    except Exception:
                        pass
                    if info.get("focusable") and (focused_ok or info.get("has_focus")):
                        info["editable"] = True
                        info["proof"] = "value_pattern_writable_focus"
    except Exception:
        pass

    # TextPattern with focus proof
    if not info["editable"]:
        try:
            tp = safe_get_pattern(control, 'TextPattern')
            if tp:
                info["text_available"] = True
                try:
                    dr = tp.DocumentRange
                    if dr:
                        ro = dr.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                        info["text_readonly"] = bool(getattr(ro, 'value', ro)) if ro is not None else None
                except Exception:
                    pass
                try:
                    sels = tp.GetSelection()
                    info["selection_count"] = (len(sels) if sels is not None else 0)
                except Exception:
                    pass
                if info["text_readonly"] is False and (info["selection_count"] is not None):
                    focused_ok = try_focus_control(control)
                    try:
                        info["has_focus"] = getattr(control, 'HasKeyboardFocus', None)
                    except Exception:
                        pass
                    if focused_ok or info.get("has_focus"):
                        info["editable"] = True
                        info["proof"] = "text_pattern_editable_focus"
        except Exception:
            pass

    # ARIA
    if not info["editable"]:
        try:
            aria_role = getattr(control, 'AriaRole', None)
            aria_props = getattr(control, 'AriaProperties', None)
            info["aria_role"] = str(aria_role) if aria_role is not None else None
            readonly = None
            if isinstance(aria_props, str):
                try:
                    kvs = [p.strip() for p in aria_props.split(';') if p.strip()]
                    amap = {}
                    for kv in kvs:
                        if '=' in kv:
                            k, v = kv.split('=', 1)
                            amap[k.strip().lower()] = v.strip().lower().strip('"\'')
                    if 'readonly' in amap:
                        readonly = (amap['readonly'] == 'true')
                except Exception:
                    pass
            info["aria_readonly"] = readonly
            role_l = (info["aria_role"].lower() if info["aria_role"] else None)
            input_roles = {'textbox', 'searchbox', 'spinbutton', 'password', 'textarea', 'input'}
            if role_l in input_roles and readonly is not True:
                try:
                    info["focusable"] = getattr(control, 'IsKeyboardFocusable', None)
                    try:
                        control.SetFocus()
                    except Exception:
                        pass
                    info["has_focus"] = getattr(control, 'HasKeyboardFocus', None)
                except Exception:
                    pass
                if info["focusable"] and info["has_focus"]:
                    info["editable"] = True
                    info["proof"] = "aria_focusable_input"
        except Exception:
            pass

    return info


def try_focus_control(control, attempts: int = 2, delay_seconds: float = 0.03) -> bool:
    """Try to set keyboard focus on a control and verify it took effect."""
    if not control:
        return False
    for _ in range(max(1, attempts)):
        try:
            control.SetFocus()
        except Exception:
            pass
        try:
            if getattr(control, 'HasKeyboardFocus', False):
                return True
        except Exception:
            pass
        try:
            time.sleep(delay_seconds)
        except Exception:
            pass
    return False

# Simple per-handle cooldown and proof cache
_last_setfocus_time_by_handle = {}
_proof_cache = {}

def _now_ms() -> float:
    try:
        return time.time() * 1000.0
    except Exception:
        return 0.0

def _native_handle_or_id(control):
    try:
        handle = getattr(control, 'NativeWindowHandle', 0)
        return handle or id(control)
    except Exception:
        return id(control)


def infer_element_type(control) -> str:
    """Infer a semantic element type: input, checkbox, radio, textarea, combobox, password, search, link, button, document, group, text, unknown."""
    if not control:
        return "unknown"
    try:
        control_type = getattr(control, 'ControlTypeName', '') or ''
        role = (str(getattr(control, 'AriaRole', '') or '')).lower()
        aria_props = getattr(control, 'AriaProperties', '') or ''
        props_map = {}
        if isinstance(aria_props, str) and aria_props:
            try:
                for kv in [p.strip() for p in aria_props.split(';') if p.strip()]:
                    if '=' in kv:
                        k, v = kv.split('=', 1)
                        props_map[k.strip().lower()] = v.strip().lower().strip('"\'')
            except Exception:
                pass

        # Direct mappings
        if control_type == 'CheckBoxControl' or role == 'checkbox':
            return 'checkbox'
        if control_type == 'RadioButtonControl' or role == 'radio':
            return 'radio'
        if control_type == 'ComboBoxControl' or role == 'combobox':
            return 'combobox'
        if control_type == 'HyperlinkControl' or role == 'link':
            return 'link'
        if control_type == 'ButtonControl' or role == 'button':
            return 'button'
        if control_type == 'DocumentControl' or role == 'document':
            return 'document'
        if control_type == 'GroupControl' or role == 'group':
            return 'group'

        # Text-like inputs
        try:
            is_password = getattr(control, 'IsPassword', None)
            if is_password is True:
                return 'password'
        except Exception:
            pass

        if role == 'searchbox':
            return 'search'
        if role == 'textbox':
            if props_map.get('multiline') in ('true', '1', 'yes'):
                return 'textarea'
            return 'text'

        if control_type == 'EditControl':
            return 'text'

        return (control_type or 'unknown').lower().replace('control', '').strip() or 'unknown'
    except Exception:
        return 'unknown'

def is_control_editable(control):
    """Checks if a UI Automation control is editable."""
    if not control:
        logger.debug("🔍 Editable check: No control provided")
        return False

    try:
        control_type = control.ControlTypeName
        automation_id = str(control.AutomationId)
        class_name = str(control.ClassName)
        logger.debug(f"🔍 Editable check: {control_type} | Class: {class_name} | ID: {automation_id}")
    except (comtypes.COMError, AttributeError) as e:
        logger.debug(f"🔍 Editable check: Error getting control properties: {e}")
        return False

    # Geometry sanity: ignore elements that are too small to be editable
    try:
        rect = getattr(control, 'BoundingRectangle', None)
        if rect is not None:
            left = getattr(rect, 'left', None)
            top = getattr(rect, 'top', None)
            right = getattr(rect, 'right', None)
            bottom = getattr(rect, 'bottom', None)
            if None not in (left, top, right, bottom):
                width = max(0, int(right) - int(left))
                height = max(0, int(bottom) - int(top))
                if width < GEOMETRY_MIN_SIZE["w"] or height < GEOMETRY_MIN_SIZE["h"]:
                    logger.debug("❌ Too small for editability (w=%s,h=%s)", width, height)
                    return False
    except Exception:
        pass

    # Hard negatives: controls that are not inputs
    never_editable_types = [
        "HyperlinkControl",  # links are not editable
        "ButtonControl",
        "TextControl", 
        "ImageControl",
        "TitleBarControl",
        "MenuItemControl",
        "CheckBoxControl",
        "RadioButtonControl",
        "ListItemControl",
        "TreeItemControl",
        "TabItemControl"
    ]

    if control_type in never_editable_types:
        logger.debug(f"❌ {control_type} is not editable by definition")
        return False

    # Fast proof 1: ValuePattern writable AND focus proof
    try:
        if hasattr(control, 'GetValuePattern'):
            is_available = control.GetPropertyValue(auto.PropertyId.IsValuePatternAvailableProperty)
            if is_available:
                value_pattern = safe_get_pattern(control, 'ValuePattern')
                if value_pattern and getattr(value_pattern, 'IsReadOnly', True) is False:
                    try:
                        focusable = getattr(control, 'IsKeyboardFocusable', False)
                    except Exception:
                        focusable = False
                    if focusable and try_focus_control(control):
                        logger.debug("✅ Editable via ValuePattern (IsReadOnly=False) with focus proof")
                        return True
    except Exception:
        pass

    # Fast proof 2: TextPattern editable (IsReadOnlyAttribute=False) and caret/selection present, with focus proof
    try:
        text_pattern = safe_get_pattern(control, 'TextPattern')
        if text_pattern:
            try:
                doc_range = text_pattern.DocumentRange
                if doc_range:
                    ro = doc_range.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                    is_ro = bool(getattr(ro, 'value', ro)) if ro is not None else True
                else:
                    is_ro = True
            except Exception:
                is_ro = True

            has_caret_or_selection = False
            try:
                sels = text_pattern.GetSelection()
                if sels is not None and len(sels) >= 1:
                    # Zero-length selection counts as caret present
                    has_caret_or_selection = True
            except Exception:
                pass

            if (not is_ro) and has_caret_or_selection and try_focus_control(control):
                logger.debug("✅ Editable via TextPattern (not read-only, caret/selection present) with focus proof")
                return True
    except Exception:
        pass

    # Quick ARIA role hint: only treat explicit input roles as editable
    try:
        aria_role = getattr(control, 'AriaRole', None)
        aria_props = getattr(control, 'AriaProperties', None)
        readonly = None
        if aria_props and isinstance(aria_props, str):
            try:
                kvs = [p.strip() for p in aria_props.split(';') if p.strip()]
                amap = {}
                for kv in kvs:
                    if '=' in kv:
                        k, v = kv.split('=', 1)
                        amap[k.strip().lower()] = v.strip().lower().strip('"\'')
                if 'readonly' in amap:
                    readonly = (amap['readonly'] == 'true')
            except Exception:
                pass

        if aria_role:
            role_l = str(aria_role).lower()
            input_roles = {'textbox', 'searchbox', 'spinbutton', 'password', 'textarea', 'input'}
            if any(r == role_l for r in input_roles):
                if readonly is True:
                    logger.debug("❌ ARIA %s marked readonly", aria_role)
                    return False
                try:
                    focusable = getattr(control, 'IsKeyboardFocusable', False)
                except Exception:
                    focusable = False
                if focusable:
                    try:
                        control.SetFocus()
                    except Exception:
                        pass
                    try:
                        if getattr(control, 'HasKeyboardFocus', False):
                            logger.debug("✅ Editable by ARIA role with focus proof: %s", aria_role)
                            return True
                    except Exception:
                        pass
                logger.debug("❌ ARIA role present but no focus proof")
                return False
            if role_l == 'combobox':
                if readonly is True:
                    logger.debug("❌ Combobox readonly=true")
                    return False
                try:
                    if hasattr(control, 'GetValuePattern'):
                        is_available = control.GetPropertyValue(auto.PropertyId.IsValuePatternAvailableProperty)
                        if is_available:
                            value_pattern = safe_get_pattern(control, 'ValuePattern')
                            if value_pattern and not value_pattern.IsReadOnly:
                                logger.debug("✅ Combobox editable via ValuePattern")
                                return True
                    for child in control.GetChildren():
                        try:
                            if getattr(child, 'ControlTypeName', '') == 'EditControl':
                                logger.debug("✅ Combobox owns EditControl child")
                                return True
                        except Exception:
                            continue
                except Exception:
                    pass
            if role_l in {'gridcell', 'cell'}:
                if readonly is True:
                    logger.debug("❌ Grid cell readonly=true")
                    return False
                try:
                    if hasattr(control, 'GetValuePattern'):
                        is_available = control.GetPropertyValue(auto.PropertyId.IsValuePatternAvailableProperty)
                        if is_available:
                            value_pattern = safe_get_pattern(control, 'ValuePattern')
                            if value_pattern and not value_pattern.IsReadOnly:
                                logger.debug("✅ Grid cell editable via ValuePattern")
                                return True
                    text_pattern = safe_get_pattern(control, 'TextPattern')
                    if text_pattern:
                        try:
                            doc_range = text_pattern.DocumentRange
                            if doc_range:
                                ro = doc_range.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                                if hasattr(ro, 'value') and ro.value is False:
                                    logger.debug("✅ Grid cell editable via TextPattern")
                                    return True
                        except Exception:
                            pass
                except Exception:
                    pass
        return False
    except Exception:
        pass

    if control_type in ["WindowControl", "TitleBarControl"]:
        logger.debug(f"❌ {control_type} is never editable")
        return False
    
    if control_type == "PaneControl":
        logger.debug("🔍 Checking PaneControl for Chrome/web input patterns...")
        
        chrome_indicators = [
            "omnibox", "address", "search", "url", "location",
            "RoundedOmniboxResultsFrame", "TopBackgroundView"
        ]
        
        for indicator in chrome_indicators:
            if (indicator.lower() in class_name.lower() or 
                indicator.lower() in automation_id.lower()):
                logger.debug(f"✅ Found Chrome input indicator in PaneControl: {indicator}")
                return True
        
        logger.debug("❌ PaneControl has no Chrome input indicators")
        return False

    try:
        if hasattr(control, 'GetValuePattern'):
            logger.debug("🔍 Checking ValuePattern...")
            try:
                is_available = control.GetPropertyValue(auto.PropertyId.IsValuePatternAvailableProperty)
                if is_available:
                    value_pattern = safe_get_pattern(control, 'ValuePattern')
                    if value_pattern:
                        is_readonly = value_pattern.IsReadOnly
                        logger.debug(f"✅ ValuePattern found, IsReadOnly: {is_readonly}")
                        return not is_readonly
                else:
                    logger.debug("❌ ValuePattern not available")
            except Exception:
                try:
                    value_pattern = safe_get_pattern(control, 'ValuePattern')
                    if value_pattern:
                        is_readonly = value_pattern.IsReadOnly
                        logger.debug(f"✅ ValuePattern found (fallback), IsReadOnly: {is_readonly}")
                        return not is_readonly
                except (comtypes.COMError, AttributeError) as e:
                    logger.debug(f"❌ Error getting ValuePattern: {e}")
    except (comtypes.COMError, AttributeError) as e:
        logger.debug(f"❌ Error checking ValuePattern: {e}")
    
    if control_type == "GroupControl":
        logger.debug("🔍 Checking GroupControl for Chrome/web input patterns...")
        
        chrome_indicators = [
            "omnibox", "address", "search", "url", "location"
        ]
        
        for indicator in chrome_indicators:
            if (indicator.lower() in class_name.lower() or 
                indicator.lower() in automation_id.lower()):
                logger.debug("✅ Found Chrome input indicator: %s", indicator)
                return True
        
        try:
            if hasattr(control, 'GetPropertyValue'):
                try:
                    role_property = control.GetPropertyValue(auto.PropertyId.LocalizedControlTypeProperty)
                    if role_property and "textbox" in str(role_property).lower():
                        logger.debug("✅ Found textbox role")
                        return True
                except Exception:
                    pass
        except Exception:
            pass
    
    if control_type == "DocumentControl":
        logger.debug("🔍 Checking DocumentControl TextPattern...")
        try:
            text_pattern = safe_get_pattern(control, 'TextPattern')
            if text_pattern:
                try:
                    is_readonly = False
                    doc_range = text_pattern.DocumentRange
                    if doc_range:
                        ro = doc_range.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                        if hasattr(ro, 'value'):
                            is_readonly = bool(ro.value)
                    if not is_readonly:
                        logger.debug("✅ DocumentControl has editable TextPattern")
                        return True
                except Exception:
                    logger.debug("TextPattern present but read-only status unknown; deferring to ValuePattern/heuristics")
            else:
                logger.debug("❌ DocumentControl has no TextPattern")
        except (comtypes.COMError, AttributeError) as e:
            logger.debug(f"❌ Error checking DocumentControl TextPattern: {e}")

    if control_type == "EditControl":
        try:
            if hasattr(control, 'GetValuePattern'):
                is_available = control.GetPropertyValue(auto.PropertyId.IsValuePatternAvailableProperty)
                if is_available:
                    value_pattern = safe_get_pattern(control, 'ValuePattern')
                    if value_pattern and getattr(value_pattern, 'IsReadOnly', True) is False:
                        logger.debug("✅ EditControl via ValuePattern (IsReadOnly=False)")
                        return True
            text_pattern = safe_get_pattern(control, 'TextPattern')
            if text_pattern:
                try:
                    doc_range = text_pattern.DocumentRange
                    if doc_range:
                        ro = doc_range.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                        if hasattr(ro, 'value') and ro.value is False:
                            logger.debug("✅ EditControl via TextPattern (IsReadOnlyAttribute=False)")
                            return True
                except Exception:
                    pass
        except Exception:
            pass
        logger.debug("❌ EditControl has no writable proof; not editable")
        return False

    if control_type == "ComboBoxControl":
        try:
            value_pattern = safe_get_pattern(control, 'ValuePattern')
            if value_pattern and getattr(value_pattern, 'IsReadOnly', True) is False:
                logger.debug("✅ ComboBoxControl via ValuePattern (IsReadOnly=False)")
                return True

            try:
                is_focusable = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
                is_enabled = control.GetPropertyValue(auto.PropertyId.IsEnabledProperty)

                if not (is_focusable and is_enabled):
                    logger.debug("❌ ComboBoxControl not focusable or not enabled")
                    return False

                supported_patterns = control.GetSupportedPatterns()
                has_text_support = (auto.PatternId.ValuePatternId in supported_patterns or 
                                    auto.PatternId.TextPatternId in supported_patterns)

                has_editable_child = False
                try:
                    children = control.GetChildren()
                    for child in children[:5]:
                        try:
                            child_patterns = child.GetSupportedPatterns()
                            if (auto.PatternId.ValuePatternId in child_patterns or 
                                auto.PatternId.TextPatternId in child_patterns):
                                if auto.PatternId.ValuePatternId in child_patterns:
                                    child_value = safe_get_pattern(child, 'ValuePattern')
                                    if child_value and not getattr(child_value, 'IsReadOnly', True):
                                        has_editable_child = True
                                        break
                                elif auto.PatternId.TextPatternId in child_patterns:
                                    has_editable_child = True
                                    break
                        except Exception:
                            continue
                except Exception:
                    pass

                if has_text_support or has_editable_child:
                    if try_focus_control(control):
                        logger.debug("✅ ComboBoxControl via pattern analysis + focus proof")
                        return True
                    else:
                        logger.debug("✅ ComboBoxControl via pattern analysis (focus failed but has text support)")
                        return True
        
            except Exception as e:
                logger.debug(f"Error in ComboBoxControl analysis: {e}")
                pass

        except Exception:
            pass
        logger.debug("❌ ComboBoxControl has no editable proof")
        return False

    logger.debug(f"❌ {control_type} failed all editable checks")
    return False


def prove_editable_with_web_fallback(control) -> bool:
    """Strict proof first, then a relaxed web-editor fallback for rich editors (e.g., ProseMirror).
    Fallback accepts TextPattern with caret/selection present after focus, even if IsReadOnlyAttribute reports True.
    Applies only to likely editor controls (Document/Edit or ARIA textbox, or class containing 'prosemirror').
    """
    if not control:
        return False
    try:
        if is_control_editable(control):
            return True
    except Exception:
        pass
    try:
        ctype = str(getattr(control, 'ControlTypeName', '') or '')
    except Exception:
        ctype = ''
    try:
        aria_role = str(getattr(control, 'AriaRole', '') or '').lower()
    except Exception:
        aria_role = ''
    try:
        class_name = str(getattr(control, 'ClassName', '') or '').lower()
    except Exception:
        class_name = ''
    likely_editor = (ctype in ('DocumentControl', 'EditControl')) or (aria_role in ('textbox', 'document')) or ('prosemirror' in class_name)
    if not likely_editor:
        return False
    try:
        tp = safe_get_pattern(control, 'TextPattern')
        if tp:
            try:
                sels = tp.GetSelection()
                sel_ok = (sels is not None and len(sels) >= 1)
            except Exception:
                sel_ok = False
            if sel_ok and try_focus_control(control):
                return True
    except Exception:
        pass
    return False


def find_editable_descendant_at_point(parent_control, x: int, y: int, max_depth: int = 2, max_children_per_level: int = 30):
    """Breadth-first search for an editable descendant whose bounding rect contains the point (x,y).
    Limits depth and children per level to keep performance acceptable on large UIA trees.
    """
    if not parent_control:
        return None
    try:
        from collections import deque
        queue = deque([(parent_control, 0)])
        visited = set()
        while queue:
            node, depth = queue.popleft()
            try:
                node_id = id(node)
                if node_id in visited:
                    continue
                visited.add(node_id)
            except Exception:
                pass

            if depth > 0:
                try:
                    rect = getattr(node, 'BoundingRectangle', None)
                    if rect is not None:
                        left = getattr(rect, 'left', None)
                        top = getattr(rect, 'top', None)
                        right = getattr(rect, 'right', None)
                        bottom = getattr(rect, 'bottom', None)
                        if None not in (left, top, right, bottom):
                            if int(left) <= x <= int(right) and int(top) <= y <= int(bottom):
                                if is_control_editable(node):
                                    return node
                except Exception:
                    pass

            if depth >= max_depth:
                continue
            try:
                count = 0
                for child in (getattr(node, 'GetChildren', lambda: [])() or []):
                    queue.append((child, depth + 1))
                    count += 1
                    if count >= max_children_per_level:
                        break
            except Exception:
                continue
    except Exception:
        return None
    return None


def find_editable_descendant_any(parent_control, max_depth: int = 4, max_children_per_level: int = 100):
    """Breadth-first search for any editable descendant (no point containment check).
    Depth/width limited for performance in complex DOMs (e.g., ProseMirror).
    """
    if not parent_control:
        return None
    try:
        from collections import deque
        queue = deque([(parent_control, 0)])
        visited = set()
        while queue:
            node, depth = queue.popleft()
            try:
                node_id = id(node)
                if node_id in visited:
                    continue
                visited.add(node_id)
            except Exception:
                pass

            if depth > 0 and is_control_editable(node):
                return node

            if depth >= max_depth:
                continue
            try:
                count = 0
                for child in (getattr(node, 'GetChildren', lambda: [])() or []):
                    queue.append((child, depth + 1))
                    count += 1
                    if count >= max_children_per_level:
                        break
            except Exception:
                continue
    except Exception:
        return None
    return None


def find_textpattern_descendant(parent_control, max_depth: int = 6, max_children_per_level: int = 200):
    """Find any descendant that exposes UIA TextPattern (fast property check), depth/width limited.
    This is useful for rich web editors where the editable node is deeply nested under a wrapper.
    """
    if not parent_control:
        return None
    try:
        from collections import deque
        queue = deque([(parent_control, 0)])
        visited = set()
        while queue:
            node, depth = queue.popleft()
            try:
                node_id = id(node)
                if node_id in visited:
                    continue
                visited.add(node_id)
            except Exception:
                pass

            if depth > 0:
                try:
                    avail = node.GetPropertyValue(auto.PropertyId.IsTextPatternAvailableProperty)
                    if avail:
                        return node
                except Exception:
                    pass

            if depth >= max_depth:
                continue
            try:
                count = 0
                for child in (getattr(node, 'GetChildren', lambda: [])() or []):
                    queue.append((child, depth + 1))
                    count += 1
                    if count >= max_children_per_level:
                        break
            except Exception:
                continue
    except Exception:
        return None
    return None


def prove_editable_with_legacy_patterns(control):
    """Alternative editability proof using LegacyIAccessiblePattern and other fallback methods.
    Useful for controls that don't expose standard ValuePattern/TextPattern but are still editable.
    """
    if not control:
        return False
    try:
        try:
            legacy = safe_get_pattern(control, 'LegacyIAccessiblePattern')
            if legacy:
                try:
                    role = int(getattr(legacy, 'CurrentRole', 0) or 0)
                    state = int(getattr(legacy, 'CurrentState', 0) or 0)
                except Exception:
                    role = 0
                    state = 0
                ROLE_SYSTEM_TEXT = 0x2A
                STATE_SYSTEM_READONLY = 0x40
                STATE_SYSTEM_FOCUSABLE = 0x100000
                if role == ROLE_SYSTEM_TEXT and (state & STATE_SYSTEM_READONLY) == 0:
                    if (state & STATE_SYSTEM_FOCUSABLE) and try_focus_control(control):
                        return True
        except Exception:
            pass

        try:
            is_focusable = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
            is_enabled = control.GetPropertyValue(auto.PropertyId.IsEnabledProperty)

            if is_focusable and is_enabled:
                if try_focus_control(control):
                    try:
                        supported_patterns = control.GetSupportedPatterns()
                        text_patterns = [
                            auto.PatternId.ValuePatternId,
                            auto.PatternId.TextPatternId,
                            auto.PatternId.LegacyIAccessiblePatternId
                        ]
                        if any(pattern in supported_patterns for pattern in text_patterns):
                            return True
                    except Exception:
                        pass
        except Exception:
            pass

        return False
    except Exception:
        return False


def detect_contenteditable_web_control(control):
    """Specialized detection for web-based contenteditable elements and rich text editors.
    Uses multiple heuristics to identify editable web controls that may not expose standard patterns.
    """
    if not control:
        return False

    try:
        control_type = getattr(control, 'ControlTypeName', '')
        class_name = control.GetPropertyValue(auto.PropertyId.ClassNameProperty) or ''
        automation_id = control.GetPropertyValue(auto.PropertyId.AutomationIdProperty) or ''
        name = control.GetPropertyValue(auto.PropertyId.NameProperty) or ''

        logger.debug(f"[WEB_DETECT] Control: {control_type}, Class: '{class_name}', AutoID: '{automation_id}', Name: '{name}'")

        never_editable_types = [
            'ButtonControl', 'HyperlinkControl', 'TextControl', 'ImageControl',
            'MenuItemControl', 'CheckBoxControl', 'RadioButtonControl',
            'ListItemControl', 'TreeItemControl', 'TitleBarControl', 'TabItemControl'
        ]

        if control_type in never_editable_types:
            logger.debug(f"[WEB_DETECT] ❌ {control_type} is never editable by definition")
            return False

        try:
            legacy = safe_get_pattern(control, 'LegacyIAccessiblePattern')
            if legacy:
                state = getattr(legacy, 'CurrentState', 0) or 0
                STATE_SYSTEM_READONLY = 0x40
                if state & STATE_SYSTEM_READONLY:
                    logger.debug("[WEB_DETECT] ❌ Control has readonly state")
                    return False
        except Exception:
            pass

        web_editor_indicators = [
            'prosemirror', 'contenteditable', 'editor', 'tinymce', 'ckeditor',
            'quill', 'draft', 'slate', 'monaco', 'codemirror', 'textarea',
            'searchbox', 'input', 'search'
        ]

        combined_text = f"{class_name} {automation_id} {name}".lower()
        has_editor_indicator = any(indicator in combined_text for indicator in web_editor_indicators)

        logger.debug(f"[WEB_DETECT] Combined text: '{combined_text}', Has indicator: {has_editor_indicator}")

        if 'prosemirror' in class_name.lower() and 'focused' in class_name.lower():
            logger.debug("[WEB_DETECT] ✅ ProseMirror focused detected!")
            return True

        if any(indicator in automation_id.lower() for indicator in ['textarea', 'input', 'editor', 'search']):
            if not any(generic in automation_id.lower() for generic in ['bubble', 'popup', 'dialog', 'modal']):
                logger.debug("[WEB_DETECT] ✅ Input-like automation_id detected!")
                return True

        if control_type == 'ComboBoxControl':
            try:
                is_focusable = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
                is_enabled = control.GetPropertyValue(auto.PropertyId.IsEnabledProperty)

                if is_focusable and is_enabled:
                    supported_patterns = control.GetSupportedPatterns()
                    has_text_patterns = (auto.PatternId.ValuePatternId in supported_patterns or
                                         auto.PatternId.TextPatternId in supported_patterns)

                    if has_text_patterns:
                        logger.debug("[WEB_DETECT] ✅ ComboBoxControl with text input capabilities detected!")
                        return True

                    try:
                        children = control.GetChildren()
                        for child in children[:3]:
                            try:
                                child_patterns = child.GetSupportedPatterns()
                                if (auto.PatternId.ValuePatternId in child_patterns or
                                    auto.PatternId.TextPatternId in child_patterns):
                                    logger.debug("[WEB_DETECT] ✅ ComboBoxControl with editable child detected!")
                                    return True
                            except Exception:
                                continue
                    except Exception:
                        pass
            except Exception:
                pass

        if has_editor_indicator:
            if control_type == 'GroupControl':
                try:
                    supported_patterns = control.GetSupportedPatterns()
                    has_text_patterns = (auto.PatternId.ValuePatternId in supported_patterns or
                                         auto.PatternId.TextPatternId in supported_patterns)

                    has_editable_child = False
                    try:
                        children = control.GetChildren()
                        for child in children[:3]:
                            try:
                                child_patterns = child.GetSupportedPatterns()
                                if (auto.PatternId.ValuePatternId in child_patterns or
                                    auto.PatternId.TextPatternId in child_patterns):
                                    has_editable_child = True
                                    break
                            except Exception:
                                continue
                    except Exception:
                        pass

                    if not (has_text_patterns or has_editable_child):
                        logger.debug("[WEB_DETECT] ❌ GroupControl has no text input capabilities")
                        return False

                except Exception:
                    pass

            try:
                is_focusable = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
                is_enabled = control.GetPropertyValue(auto.PropertyId.IsEnabledProperty)
                if is_focusable and is_enabled:
                    return True
            except Exception:
                pass

            if try_focus_control(control):
                return True

        try:
            legacy = safe_get_pattern(control, 'LegacyIAccessiblePattern')
            if legacy:
                role = getattr(legacy, 'CurrentRole', 0) or 0
                if role in [0x2A, 0x0F]:
                    if try_focus_control(control):
                        return True
        except Exception:
            pass

        if control_type == 'GroupControl' and 'prosemirror' in class_name.lower():
            try:
                children = control.GetChildren()
                for child in children:
                    try:
                        child_patterns = child.GetSupportedPatterns()
                        if (auto.PatternId.TextPatternId in child_patterns or
                            auto.PatternId.ValuePatternId in child_patterns):
                            if try_focus_control(child):
                                return True
                    except Exception:
                        continue
            except Exception:
                pass

        return False
    except Exception:
        return False


def get_target_control(x, y):
    """
    Finds the most relevant UI control at a given coordinate, with polling and searching.
    """
    try:
        control = auto.ControlFromPoint(x, y)
    except comtypes.COMError as e:
        logger.debug(f"Error: {e}")
        control = None

    if control is None:
        try:
            control = auto.ControlFromCursor()
        except comtypes.COMError as e:
            logger.debug(f"Error: {e}")
            return None

    logger.debug(f"🎯 Initial control at ({x}, {y}): {getattr(control, 'ControlTypeName', 'Unknown')}")

    if control and not is_control_editable(control):
        start_time = time.time()
        timeout = 0.3  # Poll for up to 300ms.
        logger.debug(f"🔄 Polling for editable control (timeout: {timeout}s)")
        while time.time() - start_time < timeout:
            time.sleep(0.02)
            try:
                polled_control = auto.ControlFromCursor()
                if is_control_editable(polled_control):
                    logger.debug(f"✅ Found editable control via polling: {getattr(polled_control, 'ControlTypeName', 'Unknown')}")
                    return polled_control
                if control != polled_control:
                    control = polled_control
                    logger.debug(f"🔄 Polled control changed to: {getattr(control, 'ControlTypeName', 'Unknown')}")
            except comtypes.COMError as e:
                logger.debug(f"Error during polling: {e}")
                continue

    if control and not is_control_editable(control):
        logger.debug(f"🔍 Searching hierarchy for editable controls around {getattr(control, 'ControlTypeName', 'Unknown')}")
        
        parent = control
        for level in range(3):
            if not parent:
                break
            try:
                parent = parent.GetParentControl()
                if parent:
                    logger.debug(f"   Parent L{level+1}: {getattr(parent, 'ControlTypeName', 'Unknown')}")
                    if is_control_editable(parent):
                        rect = parent.BoundingRectangle
                        if rect.left <= x < rect.right and rect.top <= y < rect.bottom:
                            logger.debug(f"✅ Found editable parent at level {level+1}")
                            return parent
            except (comtypes.COMError, AttributeError) as e:
                logger.debug(f"Error checking parent at level {level+1}: {e}")
                break
        
        def search_children_recursive(parent_control, depth=0, max_depth=2):
            if depth > max_depth:
                return None
            
            try:
                children = parent_control.GetChildren()
                logger.debug(f"   {'  ' * depth}Searching {len(children)} children at depth {depth}")
                
                for child in children:
                    child_type = getattr(child, 'ControlTypeName', 'Unknown')
                    logger.debug(f"   {'  ' * depth}Child: {child_type}")
                    
                    if is_control_editable(child):
                        try:
                            rect = child.BoundingRectangle
                            if rect.left <= x < rect.right and rect.top <= y < rect.bottom:
                                logger.debug(f"✅ Found editable child at depth {depth}: {child_type}")
                                return child
                        except (comtypes.COMError, AttributeError):
                            pass
                    
                    if child_type in ["GroupControl", "PaneControl", "DocumentControl"]:
                        result = search_children_recursive(child, depth + 1, max_depth)
                        if result:
                            return result
                            
            except (comtypes.COMError, AttributeError) as e:
                logger.debug(f"   {'  ' * depth}Error searching children at depth {depth}: {e}")
            
            return None
        
        editable_child = search_children_recursive(control)
        if editable_child:
            return editable_child
        
        try:
            parent = control.GetParentControl()
            if parent:
                for sib in parent.GetChildren():
                    try:
                        if is_control_editable(sib):
                            rect = getattr(sib, 'BoundingRectangle', None)
                            if rect and rect.left <= x < rect.right and rect.top <= y < rect.bottom:
                                logger.debug("✅ Found editable sibling containing point")
                                return sib
                    except Exception:
                        continue
        except Exception:
            pass

        try:
            logger.debug("🔍 Last resort: searching for any editable control at (%s, %s)", x, y)
            point_control = auto.ControlFromPoint(x, y)
            if point_control and point_control != control:
                logger.debug("   Point control: %s", getattr(point_control, 'ControlTypeName', 'Unknown'))
                if is_control_editable(point_control):
                    logger.debug("✅ Found editable control via ElementFromPoint")
                    return point_control
        except (comtypes.COMError, AttributeError) as e:
            logger.debug(f"Error with ElementFromPoint: {e}")

    if control:
        logger.debug(f"🎯 Final control: {getattr(control, 'ControlTypeName', 'Unknown')} (editable: {is_control_editable(control)})")
    return control

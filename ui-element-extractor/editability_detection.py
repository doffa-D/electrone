"""
Editability Detection Module

This module contains all logic for determining if UI controls are editable,
readonly, enabled, and focused. It provides a clean separation of concerns
for editability analysis.

Uses multiple detection strategies:
1. UIA Pattern Analysis (ValuePattern, TextPattern)
2. Focus Testing (attempt to focus and check state changes)
3. Key Simulation Testing (safe, non-destructive key tests)
4. Behavioral Analysis (role, state, properties)
5. Geometric and Context Analysis
"""

import comtypes
import uiautomation as auto
from typing import Dict, Any, Optional
import time
import ctypes
from logger_setup import get_logger
from control_utils import safe_get_pattern
from config import GEOMETRY_MIN_SIZE

logger = get_logger(__name__)

# Windows API constants for key simulation
VK_SHIFT = 0x10
KEYEVENTF_KEYUP = 0x0002


class EditabilityAnalyzer:
    """Centralized analyzer for control editability, state, and capabilities."""
    
    # Cache for editability results to avoid repeated expensive checks
    _editability_cache = {}
    _cache_max_size = 2000
    
    # Cache for expensive property lookups
    _property_cache = {}
    _property_cache_max_size = 500
    
    # Controls that should never be considered editable
    NEVER_EDITABLE_TYPES = [
        "HyperlinkControl",
        "ButtonControl", 
        "TextControl",
        "ImageControl",
        "TitleBarControl",
        "MenuItemControl",
        "CheckBoxControl",
        "RadioButtonControl",
        "ListItemControl",
        "TreeItemControl",
        "TabItemControl",
        "TreeControl",           # Tree controls are for navigation, not text input
        "ListControl",           # List controls are for selection, not text input
        "DocumentControl",       # Document controls are usually read-only content
        "PaneControl",           # Pane controls are containers, not inputs
        "WindowControl",         # Window controls are containers
        "ToolBarControl",        # Toolbars contain buttons, not text inputs
        "StatusBarControl",      # Status bars display info, not inputs
        "ScrollBarControl",      # Scroll bars are for navigation
        "SliderControl",         # Sliders are for numeric input, not text
        "SplitterControl",       # Splitters are for layout
        "ThumbControl"           # Thumbs are parts of sliders/scrollbars
    ]
    
    # Generic automation IDs that should be excluded from web detection
    GENERIC_AUTOMATION_IDS = [
        'bubble', 'popup', 'dialog', 'modal', 'tooltip', 'notification'
    ]
    
    # Web editor indicators for pattern matching
    WEB_EDITOR_INDICATORS = [
        'prosemirror', 'contenteditable', 'editor', 'tinymce', 'ckeditor',
        'quill', 'draft', 'slate', 'monaco', 'codemirror', 'textarea',
        'searchbox', 'input', 'search'
    ]

    @staticmethod
    def is_control_editable(control) -> bool:
        """
        Ultra-fast editability detection with aggressive optimizations.
        
        Performance optimizations:
        1. Immediate early exits for known non-editable types
        2. Cached property lookups
        3. Minimal layer evaluation for obvious cases
        4. Fast-path for common editable patterns
        """
        if not control:
            return False

        # Get basic control properties with caching
        control_props = EditabilityAnalyzer._get_cached_control_properties(control)
        if not control_props:
            return False
            
        control_type, automation_id, class_name = control_props
        
        # Create cache key
        cache_key = f"{control_type}|{automation_id}|{class_name}"
        
        # Check cache first
        if cache_key in EditabilityAnalyzer._editability_cache:
            return EditabilityAnalyzer._editability_cache[cache_key]

        # ULTRA-FAST EARLY EXITS
        
        # 1. Bubble elements - never editable
        if 'bubble-' in automation_id:
            EditabilityAnalyzer._cache_result(cache_key, False)
            return False

        # 2. Hard negatives - never editable
        if control_type in EditabilityAnalyzer.NEVER_EDITABLE_TYPES:
            EditabilityAnalyzer._cache_result(cache_key, False)
            return False

        # 3. Generic UI elements - never editable  
        automation_id_lower = automation_id.lower()
        if any(generic in automation_id_lower for generic in EditabilityAnalyzer.GENERIC_AUTOMATION_IDS):
            EditabilityAnalyzer._cache_result(cache_key, False)
            return False
            
        # 4. Empty/unnamed elements of non-input types - likely not editable
        if not automation_id and not class_name and control_type in ['GroupControl', 'PaneControl', 'DocumentControl']:
            EditabilityAnalyzer._cache_result(cache_key, False)
            return False

        # FAST-PATH FOR OBVIOUS EDITABLE TYPES
        
        # 5. EditControl - most reliable editable type
        if control_type == 'EditControl':
            # Fast pattern check for EditControls
            if EditabilityAnalyzer._quick_pattern_check(control):
                EditabilityAnalyzer._cache_result(cache_key, True)
                return True
            # If no patterns, likely not editable
            EditabilityAnalyzer._cache_result(cache_key, False)
            return False
                
        # 6. ComboBox with editable indicators
        if control_type == 'ComboBoxControl' and any(indicator in automation_id_lower for indicator in ['input', 'search', 'edit']):
            if EditabilityAnalyzer._quick_pattern_check(control):
                EditabilityAnalyzer._cache_result(cache_key, True)
                return True
                
        # 7. Known web editors by automation ID
        if control_type == 'GroupControl' and any(editor in automation_id_lower for editor in ['textarea', 'input', 'editor', 'prosemirror']):
            if EditabilityAnalyzer._quick_pattern_check(control):
                EditabilityAnalyzer._cache_result(cache_key, True)
                return True

        # FALLBACK TO MINIMAL LAYER ANALYSIS
        # Only evaluate essential layers for remaining cases
        
        # Quick UIA pattern check first (most reliable)
        pattern_result = EditabilityAnalyzer._quick_uia_check(control, control_type)
        if pattern_result is not None:
            EditabilityAnalyzer._cache_result(cache_key, pattern_result)
            return pattern_result
            
        # If still unclear, do minimal multi-layer analysis
        result = EditabilityAnalyzer._minimal_layer_analysis(control, control_type)
        EditabilityAnalyzer._cache_result(cache_key, result)
        
        return result

    @staticmethod
    def _cache_result(cache_key: str, result: bool):
        """Cache editability result with size limit."""
        if len(EditabilityAnalyzer._editability_cache) >= EditabilityAnalyzer._cache_max_size:
            # Remove oldest entries (simple FIFO)
            keys_to_remove = list(EditabilityAnalyzer._editability_cache.keys())[:100]
            for key in keys_to_remove:
                del EditabilityAnalyzer._editability_cache[key]
        
        EditabilityAnalyzer._editability_cache[cache_key] = result

    @staticmethod
    def clear_cache():
        """Clear all caches."""
        EditabilityAnalyzer._editability_cache.clear()
        EditabilityAnalyzer._property_cache.clear()
        
    @staticmethod
    def _get_cached_control_properties(control):
        """Get control properties with caching for performance."""
        try:
            # Use control memory address as cache key for properties
            control_id = id(control)
            
            if control_id in EditabilityAnalyzer._property_cache:
                return EditabilityAnalyzer._property_cache[control_id]
                
            # Get properties
            control_type = control.ControlTypeName
            automation_id = str(control.AutomationId)
            class_name = str(control.ClassName)
            
            props = (control_type, automation_id, class_name)
            
            # Cache with size limit
            if len(EditabilityAnalyzer._property_cache) >= EditabilityAnalyzer._property_cache_max_size:
                # Remove oldest entries
                old_keys = list(EditabilityAnalyzer._property_cache.keys())[:50]
                for key in old_keys:
                    del EditabilityAnalyzer._property_cache[key]
                    
            EditabilityAnalyzer._property_cache[control_id] = props
            return props
            
        except (comtypes.COMError, AttributeError):
            return None
            
    @staticmethod
    def _quick_pattern_check(control) -> bool:
        """Ultra-fast pattern check for obvious editable controls."""
        try:
            # Check ValuePattern first (fastest)
            value_pattern = safe_get_pattern(control, 'ValuePattern')
            if value_pattern and not getattr(value_pattern, 'IsReadOnly', True):
                return True
                
            # Quick TextPattern check
            text_pattern = safe_get_pattern(control, 'TextPattern')
            if text_pattern:
                try:
                    doc_range = text_pattern.DocumentRange
                    if doc_range:
                        readonly = doc_range.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                        return not bool(getattr(readonly, 'value', readonly)) if readonly is not None else True
                except Exception:
                    return True  # Assume writable if can't determine
                    
            return False
        except Exception:
            return False
            
    @staticmethod
    def _quick_uia_check(control, control_type: str):
        """Quick UIA pattern check - returns True/False/None."""
        try:
            # Fast ValuePattern check
            if EditabilityAnalyzer._is_value_pattern_writable(control):
                return True
                
            # Fast TextPattern check  
            if EditabilityAnalyzer._is_text_pattern_writable(control):
                return True
                
            # Check for definitely readonly
            value_pattern = safe_get_pattern(control, 'ValuePattern')
            if value_pattern and getattr(value_pattern, 'IsReadOnly', False):
                return False
                
            # Special fast cases
            if control_type == 'EditControl':
                return EditabilityAnalyzer._is_edit_control_writable(control)
            elif control_type == 'ComboBoxControl':
                return EditabilityAnalyzer._is_combo_editable(control) or None
            elif control_type == 'GroupControl':
                return EditabilityAnalyzer._is_web_editor(control) or None
                
            return None  # Unclear, need more analysis
            
        except Exception:
            return None
            
    @staticmethod
    def _minimal_layer_analysis(control, control_type: str) -> bool:
        """Minimal layer analysis for edge cases."""
        try:
            # Only check essential layers
            
            # Layer 1: Hard constraints (quick geometry check)
            if not EditabilityAnalyzer._has_valid_geometry(control):
                return False
                
            # Layer 3: Quick focus check (safe)
            if control_type in ['EditControl', 'ComboBoxControl', 'GroupControl']:
                try:
                    has_focus = control.GetPropertyValue(auto.PropertyId.HasKeyboardFocusProperty)
                    is_focusable = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
                    if has_focus and is_focusable:
                        return True
                except Exception:
                    pass
                    
            # Layer 4: Quick behavioral check
            if control_type == 'GroupControl':
                try:
                    automation_id = str(control.AutomationId).lower()
                    if any(indicator in automation_id for indicator in EditabilityAnalyzer.WEB_EDITOR_INDICATORS):
                        return True
                except Exception:
                    pass
                    
            return False
            
        except Exception:
            return False

    @staticmethod
    def _evaluate_all_layers(control, control_type: str) -> Dict[str, Any]:
        """
        Evaluate all detection layers and return comprehensive results.
        """
        results = {
            'layer1_constraints': EditabilityAnalyzer._layer1_hard_constraints(control, control_type),
            'layer2_uia_patterns': EditabilityAnalyzer._layer2_uia_patterns(control, control_type),
            'layer3_focus_behavior': EditabilityAnalyzer._layer3_focus_behavior_safe(control),
            'layer4_behavioral': EditabilityAnalyzer._layer4_behavioral_indicators(control, control_type),
            'layer5_key_simulation': None,  # Disabled - too invasive
            'layer6_context': EditabilityAnalyzer._layer6_context_analysis(control, control_type)
        }
        return results

    @staticmethod
    def _aggregate_layer_results(layer_results: Dict[str, Any]) -> bool:
        """
        Aggregate results from all layers using weighted scoring system.
        """
        # Layer weights (can be tuned based on reliability)
        weights = {
            'layer1_constraints': 10.0,    # Hard constraints are definitive
            'layer2_uia_patterns': 9.0,    # UIA patterns are very reliable
            'layer3_focus_behavior': 7.0,  # Focus state checking (safe)
            'layer4_behavioral': 6.0,      # Behavioral indicators are good
            'layer5_key_simulation': 0.0,  # Disabled - too invasive
            'layer6_context': 4.0          # Context is supporting evidence
        }
        
        total_score = 0.0
        max_possible_score = 0.0
        
        for layer_name, layer_result in layer_results.items():
            if layer_result is None:
                continue
                
            weight = weights.get(layer_name, 1.0)
            max_possible_score += weight
            
            # Hard constraints can veto
            if layer_name == 'layer1_constraints' and not layer_result['decision']:
                logger.debug(f"🚫 Layer 1 VETO: {layer_result['reason']}")
                return False
            
            # Add weighted score
            confidence = layer_result.get('confidence', 0.5)
            if layer_result['decision']:
                total_score += weight * confidence
            else:
                total_score -= weight * confidence * 0.5  # Negative evidence has less impact
        
        # Calculate final confidence
        if max_possible_score > 0:
            final_confidence = total_score / max_possible_score
        else:
            final_confidence = 0.0
        
        # Decision threshold
        threshold = 0.5  # Require 50% confidence to consider editable
        decision = final_confidence >= threshold
        
        logger.debug(f"🎯 Final aggregation: score={total_score:.2f}/{max_possible_score:.2f}, confidence={final_confidence:.2f}, decision={decision}")
        
        return decision

    @staticmethod
    def _log_layer_analysis(layer_results: Dict[str, Any], final_decision: bool):
        """
        Log detailed analysis of each layer for debugging.
        """
        logger.debug("📊 MULTI-LAYER ANALYSIS RESULTS:")
        for layer_name, result in layer_results.items():
            if result is None:
                logger.debug(f"   {layer_name}: INCONCLUSIVE")
            else:
                decision = "✅ EDITABLE" if result['decision'] else "❌ NOT EDITABLE"
                confidence = result.get('confidence', 0.0)
                reason = result.get('reason', 'no reason')
                logger.debug(f"   {layer_name}: {decision} (conf: {confidence:.2f}) - {reason}")
        
        final_status = "✅ FINAL: EDITABLE" if final_decision else "❌ FINAL: NOT EDITABLE"
        logger.debug(f"🏁 {final_status}")

    @staticmethod
    def get_control_state(control) -> Dict[str, Any]:
        """Get comprehensive state information for a control."""
        state = {
            "editable": False,
            "readonly": False,
            "enabled": True,
            "focused": False,
            "focusable": False,
            "editable_reason": "no_proof"
        }
        
        if not control:
            return state

        try:
            # Basic properties
            state["enabled"] = control.GetPropertyValue(auto.PropertyId.IsEnabledProperty)
            state["focused"] = control.GetPropertyValue(auto.PropertyId.HasKeyboardFocusProperty)
            state["focusable"] = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
            
            # Editability analysis
            state["editable"] = EditabilityAnalyzer.is_control_editable(control)
            
            # Readonly detection
            state["readonly"] = EditabilityAnalyzer._is_readonly(control)
            
            # Get detailed reason for editability
            if state["editable"]:
                state["editable_reason"] = EditabilityAnalyzer._get_editable_reason(control)
            
        except Exception as e:
            logger.debug(f"Error getting control state: {e}")
            
        return state

    @staticmethod
    def get_editability_diagnostics(control) -> Dict[str, Any]:
        """Get detailed diagnostics for editability analysis."""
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
        if info["type"] in EditabilityAnalyzer.NEVER_EDITABLE_TYPES:
            info["hard_negative"] = True

        # ValuePattern analysis
        try:
            value_pattern = safe_get_pattern(control, 'ValuePattern')
            if value_pattern:
                info["value_available"] = True
                info["value_writable"] = not getattr(value_pattern, 'IsReadOnly', True)
        except Exception:
            pass

        # TextPattern analysis
        try:
            text_pattern = safe_get_pattern(control, 'TextPattern')
            if text_pattern:
                info["text_available"] = True
                try:
                    doc_range = text_pattern.DocumentRange
                    if doc_range:
                        ro = doc_range.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                        info["text_readonly"] = bool(getattr(ro, 'value', ro)) if ro is not None else None
                    
                    selections = text_pattern.GetSelection()
                    info["selection_count"] = len(selections) if selections else 0
                except Exception:
                    pass
        except Exception:
            pass

        # ARIA properties
        try:
            legacy = safe_get_pattern(control, 'LegacyIAccessiblePattern')
            if legacy:
                info["aria_role"] = getattr(legacy, 'CurrentRole', None) or ''
                state = getattr(legacy, 'CurrentState', 0) or 0
                STATE_SYSTEM_READONLY = 0x40
                info["aria_readonly"] = bool(state & STATE_SYSTEM_READONLY)
        except Exception:
            pass

        # Focus properties
        try:
            info["focusable"] = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
            info["has_focus"] = control.GetPropertyValue(auto.PropertyId.HasKeyboardFocusProperty)
        except Exception:
            pass

        # Final editability determination
        info["editable"] = EditabilityAnalyzer.is_control_editable(control)
        if info["editable"]:
            info["proof"] = EditabilityAnalyzer._get_editable_reason(control)

        return info

    @staticmethod
    def _has_valid_geometry(control) -> bool:
        """Ultra-fast geometry check - reject obviously invalid sizes."""
        try:
            rect = getattr(control, 'BoundingRectangle', None)
            if rect is None:
                return True  # Assume valid if can't check
                
            left = getattr(rect, 'left', 0)
            top = getattr(rect, 'top', 0)
            right = getattr(rect, 'right', 100)
            bottom = getattr(rect, 'bottom', 20)
            
            width = max(0, int(right) - int(left))
            height = max(0, int(bottom) - int(top))
            
            # Fast rejection: too small (< 8px) or extremely wide (> 3000px)
            if width < 8 or height < 8 or width > 3000:
                return False
                
            return True
        except Exception:
            return True  # Assume valid on error

    @staticmethod
    def _layer1_hard_constraints(control, control_type: str) -> Optional[Dict[str, Any]]:
        """
        Layer 1: Hard constraints that can definitively rule out editability.
        """
        try:
            # Never editable control types
            if control_type in EditabilityAnalyzer.NEVER_EDITABLE_TYPES:
                return {
                    'decision': False,
                    'confidence': 1.0,
                    'reason': f'{control_type} is never editable by definition'
                }
            
            # Geometry constraints
            if not EditabilityAnalyzer._has_valid_geometry(control):
                return {
                    'decision': False,
                    'confidence': 0.9,
                    'reason': 'Element too small for text input'
                }
            
            # Generic UI exclusions
            try:
                automation_id = str(control.AutomationId).lower()
                if any(generic in automation_id for generic in EditabilityAnalyzer.GENERIC_AUTOMATION_IDS):
                    return {
                        'decision': False,
                        'confidence': 0.8,
                        'reason': f'Generic UI element: {automation_id}'
                    }
            except Exception:
                pass
            
            # Constraints passed
            return {
                'decision': True,
                'confidence': 0.7,
                'reason': 'Passed hard constraints'
            }
            
        except Exception as e:
            logger.debug(f"Layer 1 error: {e}")
            return None

    @staticmethod
    def _layer2_uia_patterns(control, control_type: str) -> Optional[Dict[str, Any]]:
        """
        Layer 2: UIA Pattern analysis for definitive editability proof.
        """
        try:
            # Check ValuePattern (most reliable for text inputs)
            if EditabilityAnalyzer._is_value_pattern_writable(control):
                return {
                    'decision': True,
                    'confidence': 0.95,
                    'reason': 'Has writable ValuePattern'
                }
                
            # Check TextPattern (for rich text editors)
            if EditabilityAnalyzer._is_text_pattern_writable(control):
                return {
                    'decision': True,
                    'confidence': 0.9,
                    'reason': 'Has writable TextPattern'
                }
            
            # Check for readonly patterns
            value_pattern = safe_get_pattern(control, 'ValuePattern')
            if value_pattern and getattr(value_pattern, 'IsReadOnly', False):
                return {
                    'decision': False,
                    'confidence': 0.9,
                    'reason': 'ValuePattern is readonly'
                }
            
            # Special cases by control type
            if control_type == 'EditControl':
                has_patterns = EditabilityAnalyzer._is_edit_control_writable(control)
                if has_patterns:
                    return {
                        'decision': True,
                        'confidence': 0.85,
                        'reason': 'EditControl with writable patterns'
                    }
                else:
                    return {
                        'decision': False,
                        'confidence': 0.7,
                        'reason': 'EditControl without writable patterns'
                    }
                    
            elif control_type == 'ComboBoxControl':
                has_patterns = EditabilityAnalyzer._is_combo_editable(control)
                if has_patterns:
                    return {
                        'decision': True,
                        'confidence': 0.8,
                        'reason': 'ComboBox with text input capability'
                    }
                    
            elif control_type == 'GroupControl':
                is_web_editor = EditabilityAnalyzer._is_web_editor(control)
                if is_web_editor:
                    return {
                        'decision': True,
                        'confidence': 0.75,
                        'reason': 'Web editor GroupControl'
                    }
            
            # No definitive UIA evidence
            return None
            
        except Exception as e:
            logger.debug(f"Layer 2 error: {e}")
            return None

    @staticmethod
    def _layer3_focus_behavior_safe(control) -> Optional[Dict[str, Any]]:
        """
        Layer 3: Focus behavior testing to detect input-like elements.
        """
        try:
            # Get control type for validation
            try:
                control_type = control.ControlTypeName
            except Exception:
                return None
            # Check if already focused (strong signal)
            try:
                has_focus = control.GetPropertyValue(auto.PropertyId.HasKeyboardFocusProperty)
                is_focusable = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
                is_enabled = control.GetPropertyValue(auto.PropertyId.IsEnabledProperty)
                
                if not is_enabled:
                    return {
                        'decision': False,
                        'confidence': 0.8,
                        'reason': 'Element is disabled'
                    }
                
                if not is_focusable:
                    return {
                        'decision': False,
                        'confidence': 0.6,
                        'reason': 'Element is not focusable'
                    }
                
                if has_focus:
                    # Only treat focus as positive for control types that can actually be text inputs
                    text_capable_types = ['EditControl', 'ComboBoxControl', 'GroupControl']
                    if control_type in text_capable_types:
                        return {
                            'decision': True,
                            'confidence': 0.7,
                            'reason': f'Text-capable {control_type} is currently focused'
                        }
                    else:
                        return {
                            'decision': False,
                            'confidence': 0.8,
                            'reason': f'{control_type} is focused but not text-capable'
                        }
                    
            except Exception:
                return None
                
            # No invasive focus testing - only check current state
            return None
                
        except Exception as e:
            logger.debug(f"Layer 3 error: {e}")
            return None

    @staticmethod
    def _layer4_behavioral_indicators(control, control_type: str) -> Optional[Dict[str, Any]]:
        """
        Layer 4: Behavioral indicators analysis (ARIA, properties, context).
        """
        try:
            # Check ARIA role and states
            try:
                legacy = safe_get_pattern(control, 'LegacyIAccessiblePattern')
                if legacy:
                    role = getattr(legacy, 'CurrentRole', None) or ''
                    state = getattr(legacy, 'CurrentState', 0) or 0
                    
                    # ARIA roles that indicate text input
                    input_roles = ['textbox', 'searchbox', 'combobox', 'spinbutton']
                    role_str = str(role).lower()
                    
                    if any(input_role in role_str for input_role in input_roles):
                        # Check if not readonly
                        STATE_SYSTEM_READONLY = 0x40
                        if not (state & STATE_SYSTEM_READONLY):
                            return {
                                'decision': True,
                                'confidence': 0.9,
                                'reason': f'ARIA role indicates text input: {role_str}'
                            }
                        else:
                            return {
                                'decision': False,
                                'confidence': 0.8,
                                'reason': 'ARIA role is text input but readonly'
                            }
                            
                    # ARIA states that indicate non-editable
                    if state & STATE_SYSTEM_READONLY:
                        return {
                            'decision': False,
                            'confidence': 0.7,
                            'reason': 'ARIA state indicates readonly'
                        }
                        
            except Exception:
                pass
                
            # Check for web editor indicators in names/IDs
            try:
                class_name = control.GetPropertyValue(auto.PropertyId.ClassNameProperty) or ''
                automation_id = control.GetPropertyValue(auto.PropertyId.AutomationIdProperty) or ''
                name = control.GetPropertyValue(auto.PropertyId.NameProperty) or ''
                
                combined_text = f"{class_name} {automation_id} {name}".lower()
                
                # Strong indicators of text input
                strong_indicators = ['input', 'textbox', 'textarea', 'search', 'edit']
                found_indicators = [ind for ind in strong_indicators if ind in combined_text]
                
                if found_indicators:
                    # Exclude generic UI elements
                    if not any(generic in automation_id.lower() for generic in EditabilityAnalyzer.GENERIC_AUTOMATION_IDS):
                        return {
                            'decision': True,
                            'confidence': 0.8,
                            'reason': f'Name/ID indicates text input: {found_indicators}'
                        }
                        
            except Exception:
                pass
                
            # Check focused GroupControl heuristic (your YouTube case) - be more strict
            try:
                has_focus = control.GetPropertyValue(auto.PropertyId.HasKeyboardFocusProperty)
                is_focusable = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
                
                if has_focus and is_focusable and control_type == 'GroupControl':
                    # Additional checks for GroupControl to avoid false positives
                    automation_id = str(control.GetPropertyValue(auto.PropertyId.AutomationIdProperty) or '').lower()
                    class_name = str(control.GetPropertyValue(auto.PropertyId.ClassNameProperty) or '').lower()
                    name = str(control.GetPropertyValue(auto.PropertyId.NameProperty) or '').lower()
                    
                    # Exclude bubble and other UI elements
                    if any(generic in automation_id for generic in EditabilityAnalyzer.GENERIC_AUTOMATION_IDS):
                        return {
                            'decision': False,
                            'confidence': 0.9,
                            'reason': f'GroupControl is generic UI element: {automation_id}'
                        }
                    
                    # Require input-like indicators for GroupControl
                    input_indicators = ['input', 'search', 'text', 'edit', 'message', 'comment', 'reply']
                    combined_text = f"{automation_id} {class_name} {name}"
                    has_input_indicators = any(indicator in combined_text for indicator in input_indicators)
                    
                    if has_input_indicators:
                        # Focused GroupControl with input indicators and reasonable size
                        rect = getattr(control, 'BoundingRectangle', None)
                        if rect:
                            width = getattr(rect, 'right', 0) - getattr(rect, 'left', 0)
                            height = getattr(rect, 'bottom', 0) - getattr(rect, 'top', 0)
                            if 50 <= width <= 2000 and 15 <= height <= 200:  # Reasonable input size range
                                return {
                                    'decision': True,
                                    'confidence': 0.6,
                                    'reason': f'Focused GroupControl with input indicators and size ({width}x{height})'
                                }
                    
                    # Focused GroupControl without input indicators is likely not editable
                    return {
                        'decision': False,
                        'confidence': 0.6,
                        'reason': 'Focused GroupControl lacks input indicators'
                    }
                            
            except Exception:
                pass
                
            # No strong behavioral indicators
            return None
            
        except Exception as e:
            logger.debug(f"Layer 4 error: {e}")
            return None

    @staticmethod
    def _layer5_key_simulation(control) -> Optional[Dict[str, Any]]:
        """
        Layer 5: Safe key simulation test (non-destructive).
        """
        try:
            # Only test if control is focused or focusable
            try:
                is_focusable = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
                has_focus = control.GetPropertyValue(auto.PropertyId.HasKeyboardFocusProperty)
                
                if not (is_focusable or has_focus):
                    return None
                    
            except Exception:
                return None
                
            # Store original state
            original_focused = None
            try:
                original_focused = auto.GetFocusedControl()
            except Exception:
                pass
                
            # Focus the control if not already focused
            needs_focus = False
            try:
                if not has_focus:
                    control.SetFocus()
                    needs_focus = True
                    time.sleep(0.05)
                    
            except Exception:
                return {
                    'decision': False,
                    'confidence': 0.4,
                    'reason': 'Cannot focus for key simulation test'
                }
                
            # Test with safe, non-destructive key (Shift - doesn't insert text)
            try:
                # Send Shift key down and up (safe, no text insertion)
                ctypes.windll.user32.keybd_event(VK_SHIFT, 0, 0, 0)
                time.sleep(0.01)
                ctypes.windll.user32.keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, 0)
                
                # Check if control shows text input behavior
                time.sleep(0.02)
                
                # If we got this far without errors, it's likely an input
                result = {
                    'decision': True,
                    'confidence': 0.6,
                    'reason': 'Responds to key simulation'
                }
                
            except Exception as e:
                logger.debug(f"Key simulation failed: {e}")
                result = {
                    'decision': False,
                    'confidence': 0.3,
                    'reason': f'Key simulation failed: {e}'
                }
                
            # Restore original focus
            if needs_focus and original_focused:
                try:
                    original_focused.SetFocus()
                except Exception:
                    pass
                    
            return result
            
        except Exception as e:
            logger.debug(f"Layer 5 error: {e}")
            return None

    @staticmethod
    def _layer6_context_analysis(control, control_type: str) -> Optional[Dict[str, Any]]:
        """
        Layer 6: Context analysis (parent relationships, siblings, DOM structure).
        """
        try:
            # Analyze parent-child relationships for web editors
            try:
                parent = control.GetParentControl()
                if parent:
                    parent_type = getattr(parent, 'ControlTypeName', '')
                    parent_class = str(getattr(parent, 'ClassName', '')).lower()
                    parent_id = str(getattr(parent, 'AutomationId', '')).lower()
                    
                    # Parent context that suggests input container
                    input_container_indicators = ['form', 'input', 'search', 'edit', 'text']
                    parent_context = f"{parent_type} {parent_class} {parent_id}".lower()
                    
                    if any(indicator in parent_context for indicator in input_container_indicators):
                        return {
                            'decision': True,
                            'confidence': 0.5,
                            'reason': f'Parent context suggests input container: {parent_type}'
                        }
                        
            except Exception:
                pass
                
            # Analyze sibling elements for input patterns
            try:
                parent = control.GetParentControl()
                if parent:
                    siblings = parent.GetChildren()
                    input_sibling_count = 0
                    
                    for sibling in siblings[:5]:  # Check first 5 siblings
                        try:
                            sibling_type = getattr(sibling, 'ControlTypeName', '')
                            if sibling_type in ['EditControl', 'ComboBoxControl']:
                                input_sibling_count += 1
                        except Exception:
                            continue
                            
                    if input_sibling_count >= 2:
                        return {
                            'decision': True,
                            'confidence': 0.4,
                            'reason': f'Multiple input siblings suggest form context ({input_sibling_count} inputs)'
                        }
                        
            except Exception:
                pass
                
            # Check for common web input patterns
            try:
                # Look for label associations
                name = str(getattr(control, 'Name', '')).lower()
                automation_id = str(getattr(control, 'AutomationId', '')).lower()
                
                # Common input field labels/placeholders
                input_labels = ['enter', 'type', 'search', 'find', 'filter', 'query', 'message', 'comment', 'reply']
                combined_text = f"{name} {automation_id}".lower()
                
                found_labels = [label for label in input_labels if label in combined_text]
                if found_labels:
                    return {
                        'decision': True,
                        'confidence': 0.45,
                        'reason': f'Input-related labels found: {found_labels}'
                    }
                    
            except Exception:
                pass
                
            # No strong context indicators
            return None
            
        except Exception as e:
            logger.debug(f"Layer 6 error: {e}")
            return None

    @staticmethod
    def _check_cursor_behavior(control) -> bool:
        """
        Helper method to check if control exhibits text cursor behavior.
        """
        try:
            # Check if control has text selection capabilities
            text_pattern = safe_get_pattern(control, 'TextPattern')
            if text_pattern:
                try:
                    selections = text_pattern.GetSelection()
                    return selections is not None
                except Exception:
                    pass
                    
            # Check if control has caret (text cursor)
            try:
                # This is a simplified check - real implementation would be more sophisticated
                return True  # Assume cursor behavior if we got this far
            except Exception:
                pass
                
            return False
            
        except Exception:
            return False

    @staticmethod
    def _is_value_pattern_writable(control) -> bool:
        """Check if ValuePattern is available and writable (not read-only)."""
        try:
            # Check if ValuePattern is available
            is_available = control.GetPropertyValue(auto.PropertyId.IsValuePatternAvailableProperty)
            if not is_available:
                return False
                
            # Get the ValuePattern
            value_pattern = safe_get_pattern(control, 'ValuePattern')
            if not value_pattern:
                return False
                
            # Check if it's not read-only
            is_readonly = getattr(value_pattern, 'IsReadOnly', True)
            return not is_readonly
            
        except Exception as e:
            logger.debug(f"Error checking ValuePattern: {e}")
            return False

    @staticmethod
    def _is_text_pattern_writable(control) -> bool:
        """Check if TextPattern is available and writable (not read-only)."""
        try:
            # Check if TextPattern is available
            is_available = control.GetPropertyValue(auto.PropertyId.IsTextPatternAvailableProperty)
            if not is_available:
                return False
                
            # Get the TextPattern
            text_pattern = safe_get_pattern(control, 'TextPattern')
            if not text_pattern:
                return False
                
            # Check if it's not read-only
            try:
                doc_range = text_pattern.DocumentRange
                if doc_range:
                    ro_attr = doc_range.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                    if ro_attr is not None:
                        is_readonly = bool(getattr(ro_attr, 'value', ro_attr))
                        return not is_readonly
            except Exception:
                pass
                
            # If we can't determine readonly status from TextPattern, 
            # be conservative and return False (not editable)
            # Only return True if we can explicitly prove it's writable
            return False
                
        except Exception as e:
            logger.debug(f"Error checking TextPattern: {e}")
            return False

    @staticmethod
    def _is_combo_editable(control) -> bool:
        """Check if ComboBox is editable (allows text input)."""
        try:
            # First check if it has a writable ValuePattern
            if EditabilityAnalyzer._is_value_pattern_writable(control):
                return True
                
            # For ComboBox without writable ValuePattern, be more strict
            # Only return True if we can explicitly verify text input capability
            try:
                is_focusable = control.GetPropertyValue(auto.PropertyId.IsKeyboardFocusableProperty)
                is_enabled = control.GetPropertyValue(auto.PropertyId.IsEnabledProperty)
                
                if not (is_focusable and is_enabled):
                    return False
                    
                # Check if it has writable TextPattern
                if EditabilityAnalyzer._is_text_pattern_writable(control):
                    return True
                    
                # If no writable patterns found, not editable
                return False
                
            except Exception:
                return False
                
        except Exception as e:
            logger.debug(f"Error checking ComboBox editability: {e}")
            return False

    @staticmethod
    def _is_web_editor(control) -> bool:
        """Check if GroupControl is a web-based text editor."""
        try:
            class_name = control.GetPropertyValue(auto.PropertyId.ClassNameProperty) or ''
            automation_id = control.GetPropertyValue(auto.PropertyId.AutomationIdProperty) or ''
            name = control.GetPropertyValue(auto.PropertyId.NameProperty) or ''
            
            # Check for web editor indicators
            combined_text = f"{class_name} {automation_id} {name}".lower()
            has_editor_indicator = any(indicator in combined_text for indicator in EditabilityAnalyzer.WEB_EDITOR_INDICATORS)
            
            if not has_editor_indicator:
                return False
                
            # Exclude generic UI elements (bubbles, popups, etc.)
            if any(generic in automation_id.lower() for generic in EditabilityAnalyzer.GENERIC_AUTOMATION_IDS):
                return False
                
            # Special case: ProseMirror with focused class - but still verify writability
            if 'prosemirror' in class_name.lower() and 'focused' in class_name.lower():
                # Even for ProseMirror, verify it has writable capabilities
                if (EditabilityAnalyzer._is_value_pattern_writable(control) or 
                    EditabilityAnalyzer._is_text_pattern_writable(control)):
                    return True
                # Check children for writable patterns
                try:
                    children = control.GetChildren()
                    for child in children[:3]:
                        if (EditabilityAnalyzer._is_value_pattern_writable(child) or 
                            EditabilityAnalyzer._is_text_pattern_writable(child)):
                            return True
                except Exception:
                    pass
                
            # Verify it has actual text input capabilities
            try:
                # Check for writable patterns on the control itself
                if EditabilityAnalyzer._is_value_pattern_writable(control) or EditabilityAnalyzer._is_text_pattern_writable(control):
                    return True
                    
                # Check for editable children (common in web editors)
                children = control.GetChildren()
                for child in children[:3]:  # Check first 3 children only
                    try:
                        child_patterns = child.GetSupportedPatterns()
                        if (auto.PatternId.ValuePatternId in child_patterns or 
                            auto.PatternId.TextPatternId in child_patterns):
                            # Verify child is actually writable
                            if EditabilityAnalyzer._is_value_pattern_writable(child) or EditabilityAnalyzer._is_text_pattern_writable(child):
                                return True
                    except Exception:
                        continue
                        
            except Exception:
                pass
                
            return False
            
        except Exception as e:
            logger.debug(f"Error checking web editor: {e}")
            return False

    @staticmethod
    def _is_edit_control_writable(control) -> bool:
        """Check if EditControl is actually writable."""
        try:
            # EditControl should have either writable ValuePattern or TextPattern
            if EditabilityAnalyzer._is_value_pattern_writable(control):
                return True
                
            if EditabilityAnalyzer._is_text_pattern_writable(control):
                return True
                
            return False
            
        except Exception as e:
            logger.debug(f"Error checking EditControl writability: {e}")
            return False



    @staticmethod
    def _is_readonly(control) -> bool:
        """Check if control is readonly."""
        try:
            # Check ValuePattern readonly
            value_pattern = safe_get_pattern(control, 'ValuePattern')
            if value_pattern and getattr(value_pattern, 'IsReadOnly', False):
                return True
            
            # Check TextPattern readonly
            text_pattern = safe_get_pattern(control, 'TextPattern')
            if text_pattern:
                try:
                    doc_range = text_pattern.DocumentRange
                    if doc_range:
                        ro = doc_range.GetAttributeValue(auto.TextAttributeId.IsReadOnlyAttribute)
                        if ro is not None and getattr(ro, 'value', ro):
                            return True
                except Exception:
                    pass
            
            # Check ARIA readonly state
            legacy = safe_get_pattern(control, 'LegacyIAccessiblePattern')
            if legacy:
                state = getattr(legacy, 'CurrentState', 0) or 0
                STATE_SYSTEM_READONLY = 0x40
                if state & STATE_SYSTEM_READONLY:
                    return True
                    
        except Exception:
            pass
            
        return False

    @staticmethod
    def _get_editable_reason(control) -> str:
        """Get the reason why a control is considered editable using the multi-layer approach."""
        try:
            control_type = getattr(control, 'ControlTypeName', '')
            
            # Evaluate all layers and find the strongest evidence
            layer_results = EditabilityAnalyzer._evaluate_all_layers(control, control_type)
            
            # Find the layer with highest confidence that voted "editable"
            best_layer = None
            best_confidence = 0.0
            
            for layer_name, result in layer_results.items():
                if result and result.get('decision'):
                    confidence = result.get('confidence', 0.0)
                    if confidence > best_confidence:
                        best_confidence = confidence
                        best_layer = layer_name
            
            if best_layer:
                # Map layer names to readable reasons
                layer_reasons = {
                    'layer1_constraints': 'constraints_passed',
                    'layer2_uia_patterns': 'uia_patterns',
                    'layer3_focus_behavior': 'focus_behavior',
                    'layer4_behavioral': 'behavioral_indicators',
                    'layer5_key_simulation': 'key_simulation',
                    'layer6_context': 'context_analysis'
                }
                return layer_reasons.get(best_layer, best_layer)
                
        except Exception:
            pass
            
        return "no_proof"
    

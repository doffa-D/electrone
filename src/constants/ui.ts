/**
 * UI CONSTANTS FOR ELECTRON POPUP SIZING
 * 
 * This file defines all UI dimensions and spacing values used across the application.
 * Using constants ensures consistency and allows centralized updates.
 */

export const WINDOW_CONFIG = {
  POPUP: {
    // Card width in pixels (24rem = 384px)
    WIDTH: 384,
    // Minimum height for the popup
    MIN_HEIGHT: 300,
    // Common card sizes
    SIZES: {
      SMALL: 320,      // Compact forms
      MEDIUM: 384,     // Standard card size (24rem)
      LARGE: 512,      // Wide forms with more content
    },
  },
};

export const LAYOUT = {
  // Wrapper padding - always use p-0 for exact measurements
  WRAPPER_PADDING: 0,
  // Flex alignment for centering
  FLEX_CENTER: 'flex items-center justify-center',
};

export const CARD_PATTERNS = {
  /**
   * Standard responsive pattern for all cards:
   * Wrapper class: 'flex items-center justify-center p-0 w-max'
   * Card class: `w-[${WINDOW_CONFIG.POPUP.WIDTH}px]`
   */
  WRAPPER: 'flex items-center justify-center p-0 w-max',
  CARD_SMALL: `w-[${WINDOW_CONFIG.POPUP.SIZES.SMALL}px]`,
  CARD_MEDIUM: `w-[${WINDOW_CONFIG.POPUP.SIZES.MEDIUM}px]`,
  CARD_LARGE: `w-[${WINDOW_CONFIG.POPUP.SIZES.LARGE}px]`,
};

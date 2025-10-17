import { screen } from 'electron';

const DEFAULT_CONFIG = {
  bubble: {
    size: 48,
  },
  positioning: {
    screenProtection: {
      margin: 10,
      cornerZone: 50,
    },
    tailHeight: 12,
    hysteresisBuffer: 50,
    screenZoneThreshold: 0.4,
    minTailPosition: 24,
  },
};

export class PositionManager {
  
  static GAP = 2; // px to prevent overlap

  constructor() {
    this.config = DEFAULT_CONFIG;
    this.lastPositioningMode = null;
    this.lastDistance = null;
  }

  getPositioningConfig() {
    return this.config.positioning;
  }

  getAllDisplays() {
    try {
      const displays = screen.getAllDisplays();
      const primaryDisplay = screen.getPrimaryDisplay();
      
      return displays.map(display => ({
        id: display.id,
        bounds: display.bounds,
        workArea: display.workArea,
        scaleFactor: display.scaleFactor,
        isPrimary: display.id === primaryDisplay.id,
      }));
    } catch (error) {
      throw new Error('Failed to get display information', { cause: error });
    }
  }

  getDisplayAtPosition(position) {
    try {
      const electronDisplay = screen.getDisplayNearestPoint(position);
      const primaryDisplay = screen.getPrimaryDisplay();
      
      return {
        id: electronDisplay.id,
        bounds: electronDisplay.bounds,
        workArea: electronDisplay.workArea,
        scaleFactor: electronDisplay.scaleFactor,
        isPrimary: electronDisplay.id === primaryDisplay.id,
      };
    } catch (error) {
      throw new Error('Failed to get display at position', { cause: error });
    }
  }

  getDefaultBubblePosition() {
    try {
      const primaryDisplay = screen.getPrimaryDisplay();
      const screenBounds = primaryDisplay.bounds;
      const bubbleSize = this.config.bubble.size;
      const margin = this.config.positioning.screenProtection.margin;

      const positions = {
        'bottom-right': {
          x: screenBounds.x + screenBounds.width - bubbleSize - margin,
          y: screenBounds.y + screenBounds.height - bubbleSize - margin,
        },
        'bottom-left': {
          x: screenBounds.x + margin,
          y: screenBounds.y + screenBounds.height - bubbleSize - margin,
        },
        'top-right': {
          x: screenBounds.x + screenBounds.width - bubbleSize - margin,
          y: screenBounds.y + margin,
        },
        'top-left': {
          x: screenBounds.x + margin,
          y: screenBounds.y + margin,
        },
      };

      const position = positions[this.config.bubble.defaultPosition];

      return position;
    } catch (error) {
      throw new Error('Failed to calculate default bubble position', { cause: error });
    }
  }

  clampToScreen(position, size, enableSnapping = false) {
    try {
      const { bounds: screenBounds } = this.getScreenResolution(position);

      const protectionMargin = this.config.positioning.screenProtection.margin;
      const cornerProtectionZone = this.config.positioning.screenProtection.cornerZone;

      const minX = screenBounds.x + protectionMargin;
      const maxX = screenBounds.x + screenBounds.width - size.width - protectionMargin;
      const minY = screenBounds.y + protectionMargin;
      const maxY = screenBounds.y + screenBounds.height - size.height - protectionMargin;

      let x = Math.max(minX, Math.min(position.x, maxX));
      let y = Math.max(minY, Math.min(position.y, maxY));

      const isNearLeftEdge = x - screenBounds.x <= cornerProtectionZone;
      const isNearRightEdge = (screenBounds.x + screenBounds.width) - (x + size.width) <= cornerProtectionZone;
      const isNearTopEdge = y - screenBounds.y <= cornerProtectionZone;
      const isNearBottomEdge = (screenBounds.y + screenBounds.height) - (y + size.height) <= cornerProtectionZone;

      if ((isNearLeftEdge || isNearRightEdge) && (isNearTopEdge || isNearBottomEdge)) {
        
        if (isNearLeftEdge && isNearTopEdge) {
          x = Math.max(x, screenBounds.x + cornerProtectionZone);
          y = Math.max(y, screenBounds.y + cornerProtectionZone);
        } else if (isNearRightEdge && isNearTopEdge) {
          x = Math.min(x, screenBounds.x + screenBounds.width - size.width - cornerProtectionZone);
          y = Math.max(y, screenBounds.y + cornerProtectionZone);
        } else if (isNearLeftEdge && isNearBottomEdge) {
          x = Math.max(x, screenBounds.x + cornerProtectionZone);
          y = Math.min(y, screenBounds.y + screenBounds.height - size.height - cornerProtectionZone);
        } else if (isNearRightEdge && isNearBottomEdge) {
          x = Math.min(x, screenBounds.x + screenBounds.width - size.width - cornerProtectionZone);
          y = Math.min(y, screenBounds.y + screenBounds.height - size.height - cornerProtectionZone);
        }
      }

      if (enableSnapping) {
        const snapDistance = 15;
        const protectedMinX = screenBounds.x + protectionMargin;
        const protectedMaxX = screenBounds.x + screenBounds.width - size.width - protectionMargin;
        const protectedMinY = screenBounds.y + protectionMargin;
        const protectedMaxY = screenBounds.y + screenBounds.height - size.height - protectionMargin;

        if (Math.abs(x - protectedMinX) <= snapDistance) x = protectedMinX;
        else if (Math.abs(x - protectedMaxX) <= snapDistance) x = protectedMaxX;

        if (Math.abs(y - protectedMinY) <= snapDistance) y = protectedMinY;
        else if (Math.abs(y - protectedMaxY) <= snapDistance) y = protectedMaxY;
      }

      const finalPosition = {
        x: Math.round(x),
        y: Math.round(y)
      };

      return finalPosition;
    } catch (error) {
      console.error('PositionManager: Error in clampToScreen:', error);
      throw new Error('Failed to clamp position to screen', { 
        cause: {
          position, 
          size, 
          originalError: error 
        }
      });
    }
  }

  clampRectToScreen(rect, enableSnapping = false) {
    const { x, y, width, height } = rect;
    const clampedPosition = this.clampToScreen({ x, y }, { width, height }, enableSnapping);
    return { ...clampedPosition, width, height };
  }

  calculatePopupPositionFixed(bubblePosition, popupSize, preferredSide) {
    try {
      const bubbleSize = this.config.bubble.size;
      const { bounds: screenBounds } = this.getScreenResolution(bubblePosition);

      const spaceAbove = bubblePosition.y - screenBounds.y;
      const spaceBelow = (screenBounds.y + screenBounds.height) - (bubblePosition.y + bubbleSize);
      
      const popupNeedsHeight = popupSize.height;

      let side;

      const stickThreshold = popupNeedsHeight + this.config.positioning.hysteresisBuffer;
      const switchThreshold = popupNeedsHeight;

      if (preferredSide === 'above') {
        if (spaceAbove >= stickThreshold) {
          side = 'above';
        } else if (spaceBelow >= switchThreshold) {
          side = 'below';
        } else {
          side = 'above';
        }
      } else if (preferredSide === 'below') {
        if (spaceBelow >= stickThreshold) {
          side = 'below';
        } else if (spaceAbove >= switchThreshold) {
          side = 'above';
        } else {
          side = 'below';
        }
      } else {
        if (spaceAbove >= popupNeedsHeight && spaceAbove >= spaceBelow + this.config.positioning.hysteresisBuffer) {
          side = 'above';
        } else if (spaceBelow >= popupNeedsHeight) {
          side = 'below';
        } else {
          side = spaceAbove > spaceBelow ? 'above' : 'below';
        }
      }
      
      let targetPopupPosition;
      const bubbleCenterX = bubblePosition.x + bubbleSize / 2;
      
      const leftZone = screenBounds.x + screenBounds.width * this.config.positioning.screenZoneThreshold;
      const rightZone = screenBounds.x + screenBounds.width * (1 - this.config.positioning.screenZoneThreshold);

      const minTailPosition = this.config.positioning.minTailPosition;
      const maxTailPosition = popupSize.width - this.config.positioning.minTailPosition;

      let targetPopupX;

      if (bubbleCenterX < leftZone) {
        targetPopupX = bubbleCenterX - minTailPosition;
      } else if (bubbleCenterX > rightZone) {
        targetPopupX = bubbleCenterX - maxTailPosition;
      } else {
        targetPopupX = bubbleCenterX - (popupSize.width / 2);
      }

      if (side === 'above') {
        targetPopupPosition = {
          x: targetPopupX,
          y: bubblePosition.y - popupSize.height - this.config.positioning.tailHeight,
        };
      } else { // 'below'
        targetPopupPosition = {
          x: targetPopupX,
          y: bubblePosition.y + bubbleSize + this.config.positioning.tailHeight,
        };
      }

      const displays = this.getAllDisplays();
      const virtualDesktop = this.calculateVirtualDesktopBounds(displays);
      const minX = virtualDesktop.x;
      const maxX = virtualDesktop.x + virtualDesktop.width - popupSize.width;
      targetPopupPosition.x = Math.round(Math.max(minX, Math.min(targetPopupPosition.x, maxX)));

      return { position: targetPopupPosition, side };
    } catch (error) {
      throw new Error('Failed to calculate smart popup position', { 
        cause: {
          bubblePosition, 
          popupSize,
          originalError: error 
        }
      });
    }
  }

  getScreenResolution(position) {
    const display = this.getDisplayAtPosition(position);
    return {
      bounds: display.bounds,
      displayId: display.id
    };
  }

  getScreenBounds(position) {
    return this.getScreenResolution(position);
  }

  getBubblePositionFromMouse(mousePosition, actualBubbleSize) {
    try {
      const bubbleSize = actualBubbleSize || { width: this.config.bubble.size, height: this.config.bubble.size };

      const rawX = mousePosition.x - bubbleSize.width / 2;
      const rawY = mousePosition.y - bubbleSize.height / 2;
      
      const bubblePosition = {
        x: Math.round(rawX),
        y: Math.round(rawY),
      };

      const clampedPosition = this.clampToMultiScreenBounds(bubblePosition, bubbleSize);

      return clampedPosition;
    } catch (error) {
      throw new Error('Failed to calculate bubble position from mouse', {
        cause: {
          mousePosition,
          originalError: error
        }
      });
    }
  }

  clampToMultiScreenBounds(position, size) {
    try {
      const displays = this.getAllDisplays();
      
      if (displays.length === 1) {
        const screenBounds = displays[0].bounds;
        return this.clampToScreenWithResolution(position, size, screenBounds);
      }

      const virtualDesktop = this.calculateVirtualDesktopBounds(displays);

      const minX = virtualDesktop.x;
      const maxX = virtualDesktop.x + virtualDesktop.width - size.width;
      const minY = virtualDesktop.y;
      const maxY = virtualDesktop.y + virtualDesktop.height - size.height;

      const popupRect = {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height
      };

      const isVisibleOnAnyScreen = displays.some(display => 
        this.rectanglesOverlap(popupRect, display.bounds)
      );

      if (!isVisibleOnAnyScreen) {
        return this.snapToNearestScreen(position, size, displays);
      }

      let x = Math.max(minX, Math.min(position.x, maxX));
      let y = Math.max(minY, Math.min(position.y, maxY));

      const finalPosition = { x: Math.round(x), y: Math.round(y) };
      
      return finalPosition;
    } catch (error) {
      console.error('PositionManager: Error in multi-screen popup clamping:', error);
      const primaryDisplay = screen.getPrimaryDisplay();
      return this.clampToScreenWithResolution(position, size, primaryDisplay.bounds);
    }
  }

  calculateVirtualDesktopBounds(displays) {
    if (displays.length === 0) {
      throw new Error('No displays available');
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    displays.forEach(display => {
      minX = Math.min(minX, display.bounds.x);
      minY = Math.min(minY, display.bounds.y);
      maxX = Math.max(maxX, display.bounds.x + display.bounds.width);
      maxY = Math.max(maxY, display.bounds.y + display.bounds.height);
    });

    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY
    };
  }

  rectanglesOverlap(rect1, rect2) {
    return rect1.x < rect2.x + rect2.width &&
           rect1.x + rect1.width > rect2.x &&
           rect1.y < rect2.y + rect2.height &&
           rect1.y + rect1.height > rect2.y;
  }

  snapToNearestScreen(position, size, displays) {
    let nearestScreen = displays[0];
    let minDistance = Infinity;

    displays.forEach(display => {
      const centerX = display.bounds.x + display.bounds.width / 2;
      const centerY = display.bounds.y + display.bounds.height / 2;
      const distance = Math.sqrt(
        Math.pow(position.x - centerX, 2) + Math.pow(position.y - centerY, 2)
      );
      
      if (distance < minDistance) {
        minDistance = distance;
        nearestScreen = display;
      }
    });

    return this.clampToScreenWithResolution(position, size, nearestScreen.bounds);
  }

  clampToScreenWithResolution(position, size, screenBounds) {
    const protectionMargin = this.config.positioning.screenProtection.margin;
    const cornerProtectionZone = this.config.positioning.screenProtection.cornerZone;

    const minX = screenBounds.x + protectionMargin;
    const maxX = screenBounds.x + screenBounds.width - size.width - protectionMargin;
    const minY = screenBounds.y + protectionMargin;
    const maxY = screenBounds.y + screenBounds.height - size.height - protectionMargin;

    let x = Math.max(minX, Math.min(position.x, maxX));
    let y = Math.max(minY, Math.min(position.y, maxY));

    const isNearLeftEdge = x - screenBounds.x <= cornerProtectionZone;
    const isNearRightEdge = (screenBounds.x + screenBounds.width) - (x + size.width) <= cornerProtectionZone;
    const isNearTopEdge = y - screenBounds.y <= cornerProtectionZone;
    const isNearBottomEdge = (screenBounds.y + screenBounds.height) - (y + size.height) <= cornerProtectionZone;

    if ((isNearLeftEdge || isNearRightEdge) && (isNearTopEdge || isNearBottomEdge)) {
      
      if (isNearLeftEdge && isNearTopEdge) {
        x = Math.max(x, screenBounds.x + cornerProtectionZone);
        y = Math.max(y, screenBounds.y + cornerProtectionZone);
      } else if (isNearRightEdge && isNearTopEdge) {
        x = Math.min(x, screenBounds.x + screenBounds.width - size.width - cornerProtectionZone);
        y = Math.max(y, screenBounds.y + cornerProtectionZone);
      } else if (isNearLeftEdge && isNearBottomEdge) {
        x = Math.max(x, screenBounds.x + cornerProtectionZone);
        y = Math.min(y, screenBounds.y + screenBounds.height - size.height - cornerProtectionZone);
      } else if (isNearRightEdge && isNearBottomEdge) {
        x = Math.min(x, screenBounds.x + screenBounds.width - size.width - cornerProtectionZone);
        y = Math.min(y, screenBounds.y + screenBounds.height - size.height - cornerProtectionZone);
      }
    }

    return {
      x: Math.round(x),
      y: Math.round(y)
    };
  }

  async placeBubbleByBoundingBox(box, click) {
    try {
      const bubbleSize = { width: this.config.bubble.size, height: this.config.bubble.size };
      const offset = 28;

      const anchors = [
        { name: 'OutsideTopLeft', cx: box.left - offset, cy: box.top - offset },
        { name: 'OutsideTopRight', cx: box.left + box.width + offset, cy: box.top - offset },
        { name: 'OutsideBottomLeft', cx: box.left - offset, cy: box.top + box.height + offset },
        { name: 'OutsideBottomRight', cx: box.left + box.width + offset, cy: box.top + box.height + offset },
      ];

      const basePreference = {
        OutsideBottomRight: 5,
        OutsideBottomLeft: 4,
        OutsideTopRight: 3,
        OutsideTopLeft: 2,
      };

      let best = null;
      let bestScore = -Infinity;

      for (let i = 0; i < anchors.length; i++) {
        const anchor = anchors[i];
        const target = {
          x: anchor.cx - bubbleSize.width / 2,
          y: anchor.cy - bubbleSize.height / 2
        };

        const clamped = this.clampToScreen(target, bubbleSize);
        
        let score = basePreference[anchor.name] || 0;

        const dx = Math.abs(clamped.x - target.x);
        const dy = Math.abs(clamped.y - target.y);
        score -= (dx + dy) * 0.1;

        if (score > bestScore) {
          bestScore = score;
          best = clamped;
        }
      }

      if (!best) {
        return this.getDefaultBubblePosition();
      }

      return best;

    } catch (error) {
      console.error('PositionManager: Failed to place bubble by bounding box:', error);
      return this.getDefaultBubblePosition();
    }
  }
}

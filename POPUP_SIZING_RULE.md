# Popup Card Sizing Rule

## Overview

All cards displayed in Electron popup windows must follow a strict sizing pattern to ensure exact dimension matching between React rendering and Electron window dimensions.

## The Problem

Without proper constraints, card widths collapse to minimal sizes (e.g., 201px instead of 384px) because:
- Flex containers without explicit dimensions force children to shrink
- `w-full` has no reference width to expand into
- ResizeObserver measures inaccurate body dimensions
- Electron receives wrong window size values

## Solution: Three-Layer Approach

### Layer 1: Wrapper Container
```tsx
<div className="flex items-center justify-center p-0 w-max">
```

**Critical Classes:**
- `flex items-center justify-center` — centers card vertically and horizontally
- `p-0` — removes all padding for exact measurements
- `w-max` — CRITICAL — sizes wrapper to fit its content (the card)

Without `w-max`, the wrapper has undefined width and constrains children.

### Layer 2: Card Component
```tsx
<Card className="w-[384px]">
```

**Critical Class:**
- `w-[384px]` — CRITICAL — explicit fixed width (24rem = 384px)

Use constants from `src/constants/ui.ts`:
```tsx
import { WINDOW_CONFIG } from '@/src/constants/ui'

<Card className={`w-[${WINDOW_CONFIG.POPUP.SIZES.MEDIUM}px]`}>
```

Common sizes:
- `SMALL: 320px` — compact forms
- `MEDIUM: 384px` — standard card size
- `LARGE: 512px` — wide forms with more content

### Layer 3: Measurement & Resizing
In `PopupPage.tsx` or similar:
```tsx
useEffect(() => {
  const updateSize = async () => {
    // Measure actual rendered dimensions
    const rect = document.body.getBoundingClientRect()
    // Send to Electron
    window.electronAPI.setSize(rect.width, rect.height)
  }
  
  // Initial measurement
  setTimeout(updateSize, 100)
  
  // Continuous monitoring
  const observer = new ResizeObserver(updateSize)
  observer.observe(document.body)
  
  return () => observer.disconnect()
}, [])
```

## Why `getBoundingClientRect()` Over `scrollWidth`?

- `getBoundingClientRect()` — returns actual rendered dimensions including CSS transforms, borders, padding
- `scrollWidth` — unreliable with Tailwind theming and custom CSS

## Implementation Checklist

- [ ] Wrapper uses `flex items-center justify-center p-0 w-max`
- [ ] Card has explicit width from `WINDOW_CONFIG.POPUP.SIZES`
- [ ] ResizeObserver monitors `document.body`
- [ ] `window.electronAPI.setSize()` called with accurate rect dimensions
- [ ] `useContentSize: true` set in Electron BrowserWindow config

## Common Mistakes

❌ **Wrong:**
```tsx
<Card className="w-full max-w-sm">  // max-w-sm has no constraint
<div className="flex gap-4">        // w-max missing
```

✅ **Correct:**
```tsx
<div className="flex items-center justify-center p-0 w-max">
  <Card className={`w-[${WINDOW_CONFIG.POPUP.SIZES.MEDIUM}px]`}>
```

## Adding New Cards

1. Choose size from `WINDOW_CONFIG.POPUP.SIZES`
2. Wrap in standard container with `w-max`
3. Set card width using constants
4. Use existing PopupPage resize logic
5. Test Electron window displays correct dimensions

## Related Files

- `src/constants/ui.ts` — sizing constants
- `src/pages/PopupPage.tsx` — reference implementation with ResizeObserver
- `electron/popup/PopupManager.js` — Electron-side window configuration

export function buildBubbleHTML(params) {
  const { bubbleSize, iconPath, clickCooldown } = params;
  const logoSize = bubbleSize; // Icon fills entire bubble (100%)
  
  // Fallback to gradient background if icon doesn't exist
  const useGradient = !iconPath;

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=${bubbleSize}, height=${bubbleSize}, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'unsafe-inline'; img-src 'self' file:; script-src 'self' 'unsafe-inline';">
  <style>
    * { box-sizing: border-box; }
    html { width: ${bubbleSize}px; height: ${bubbleSize}px; overflow: hidden; zoom: 1; -webkit-transform: scale(1); transform: scale(1); }
    body { margin: 0; padding: 0; width: ${bubbleSize}px; height: ${bubbleSize}px; background: transparent; overflow: hidden; user-select: none; -webkit-user-select: none; position: absolute; top: 0; left: 0; transition: opacity 0.2s ease, transform 0.2s ease; }
    .bubble { 
      width: ${bubbleSize}px; 
      height: ${bubbleSize}px; 
      cursor: pointer; 
      border-radius: 16px; 
      position: absolute; 
      top: 0; 
      left: 0; 
      transition: opacity 0.2s ease, transform 0.2s ease;
      ${useGradient ? 
        `background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); 
         display: flex; 
         align-items: center; 
         justify-content: center; 
         font-size: ${Math.floor(bubbleSize * 0.4)}px; 
         font-weight: bold; 
         color: white; 
         font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;` 
        : 
        `background-color: transparent; 
         background-image: url('file:///${iconPath.replace(/\\/g, '/')}'); 
         background-size: ${logoSize}px ${logoSize}px; 
         background-repeat: no-repeat; 
         background-position: center;`
      }
    }
    .bubble:hover { opacity: 0.9; transform: scale(1.05); transition: transform 0.2s ease; }
    .bubble:active { opacity: 0.8; }
  </style>
</head>
<body>
  <div class="bubble" id="bubble">${useGradient ? 'G' : ''}</div>
  <script>
    console.log('Bubble HTML loaded');
    console.log('bubbleAPI available:', !!window.bubbleAPI);
    
    let isDragging = false;
    let dragThresholdMet = false;
    let lastClickTime = 0;
    const clickCooldown = ${clickCooldown};
    const bubble = document.getElementById('bubble');
    if (!bubble) { console.error('Bubble element missing'); }

    bubble.addEventListener('mousedown', (e) => {
      // Only respond to left clicks
      if (e.button !== 0) return;

      console.log('[Bubble] Mouse down detected, starting drag');
      isDragging = true;
      dragThresholdMet = false;
      const startPos = { x: e.screenX, y: e.screenY };
      
      // Notify the main process that a drag gesture has started
      console.log('[Bubble] Calling startDrag with:', startPos);
      window.bubbleAPI.startDrag(startPos.x, startPos.y).catch(console.error);
      
      const onMouseMove = (moveEvent) => {
        if (!isDragging) return;

        // Check if the mouse has moved beyond a small threshold
        const distance = Math.sqrt(
          Math.pow(moveEvent.screenX - startPos.x, 2) +
          Math.pow(moveEvent.screenY - startPos.y, 2)
        );
        
        console.log('[Bubble] Mouse move distance:', distance);
        
        if (distance > 5) { // 5px drag threshold
          dragThresholdMet = true;
          console.log('[Bubble] Drag threshold met, sending move event');
        }

        // Only send move events if it's confirmed to be a drag
        if (dragThresholdMet) {
          console.log('[Bubble] Sending drag move:', moveEvent.screenX, moveEvent.screenY);
          window.bubbleAPI.dragMove(moveEvent.screenX, moveEvent.screenY).catch(console.error);
        }
      };
      
      const onMouseUp = (upEvent) => {
        if (!isDragging) return;
        isDragging = false;
        
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);

        // Notify the main process that the drag gesture has ended
        window.bubbleAPI.endDrag().catch(console.error);
        
        // If the drag threshold was never met, we treat it as a click.
        if (!dragThresholdMet) {
          const currentTime = Date.now();
          if ((currentTime - lastClickTime) > clickCooldown) {
            lastClickTime = currentTime;
            console.log('[Bubble] Click detected, toggling popup.');
            window.bubbleAPI.openMain().catch(console.error);
          }
        } else {
          console.log('[Bubble] Drag ended.');
        }
      };
      
      console.log('[Bubble] Attaching mousemove and mouseup listeners');
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });

    document.addEventListener('contextmenu', (e) => { e.preventDefault(); });
  </script>
</body>
</html>`;
}

import React, { useEffect } from 'react';

const PopupPage: React.FC = () => {
  useEffect(() => {
    const updateSizeAndPosition = async () => {
      // Log content size
      const contentWidth = document.documentElement.scrollWidth;
      const contentHeight = document.documentElement.scrollHeight;
      window.electronAPI.log(`Full content size: ${contentWidth}px width, ${contentHeight}px height`);
      
      // Resize the window to fit the content
      window.electronAPI.setSize(contentWidth, contentHeight);

      // Fetch window and bubble positions
      const popupResult = await window.electronAPI.getPopupPosition();
      const bubbleResult = await window.electronAPI.getBubblePosition();

      // Calculate and log the gap if both positions are available
      if (popupResult.success && bubbleResult.success) {
        const popupPos = popupResult.position;
        const bubblePos = bubbleResult.position;
        const bubbleSize = 48; // The bubble's diameter
        
        // Log raw positions
        window.electronAPI.log(`Popup position: x=${popupPos.x}, y=${popupPos.y}`);
        window.electronAPI.log(`Bubble position: x=${bubblePos.x}, y=${bubblePos.y}`);

        // Get and log display info
        const popupDisplayResult = await window.electronAPI.getDisplayInfo(popupPos);
        if (popupDisplayResult.success) {
          window.electronAPI.log(`Popup is on display ${popupDisplayResult.display.id} with bounds: ${JSON.stringify(popupDisplayResult.display.bounds)}`);
        }
        
        const bubbleDisplayResult = await window.electronAPI.getDisplayInfo(bubblePos);
        if (bubbleDisplayResult.success) {
          window.electronAPI.log(`Bubble is on display ${bubbleDisplayResult.display.id} with bounds: ${JSON.stringify(bubbleDisplayResult.display.bounds)}`);
        }
      }
    };

    // Use a small timeout to ensure the initial layout is complete before measuring
    const timeoutId = setTimeout(updateSizeAndPosition, 100);

    // Use a ResizeObserver to automatically update size and positions whenever content changes
    const observer = new ResizeObserver(updateSizeAndPosition);
    observer.observe(document.body);

    // Cleanup function to stop observing when the component is unmounted
    return () => {
      clearTimeout(timeoutId);
      observer.disconnect();
    };
  }, []);

  return (
    <div className="flex flex-col bg-background text-foreground p-4">
      <header className="mb-4">
        <h1 className="text-2xl font-bold">Simplified Popup</h1>
      </header>
      <main className="flex-grow">
        <p>This is the new, simplified single-page content for the popup window.</p>
        <div style={{ height: 200, background: 'lightgray', marginTop: 10 }}>A tall box to demonstrate sizing.</div>
      </main>
      <footer className="text-xs text-muted-foreground">
        <p>Popup content area</p>
      </footer>
    </div>
  );
};

export default PopupPage;

import React, { useState, useEffect, useRef } from "react";
import { WINDOW_CONFIG, LAYOUT, COLORS, EFFECTS } from "../../constants/ui";
import Tail from "./components/Tail";
import { BasicCard } from "./cards";

const PopupApp: React.FC = () => {
  const [attachmentSide, setAttachmentSide] = useState<"above" | "below">("above");
  const [tailPosition, setTailPosition] = useState<number>(200); // Default center position
  const [tailReady, setTailReady] = useState<boolean>(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const [isDebug, setIsDebug] = useState(false);
  const [contentSize, setContentSize] = useState<{ width: number; height: number } | null>(null);

  // Observe content size changes for dynamic sizing
  useEffect(() => {
    if (!contentRef.current) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        const newWidth = Math.round(entry.contentRect.width);
        const newHeight = Math.round(entry.contentRect.height);
        
        // if (isDebug) console.log('[PopupApp] Content size changed:', newWidth, 'x', newHeight, '-> calling setSize');
        // console.log('📏 [PopupApp] Content ResizeObserver:', { width: newWidth, height: newHeight });
        
        if (window.electronAPI?.setSize) {
          window.electronAPI.setSize(newWidth, newHeight);
        }
      }
    });

    observer.observe(contentRef.current);

    // Initial measurement
    if (contentRef.current) {
      const rect = contentRef.current.getBoundingClientRect();
      setContentSize({ width: rect.width, height: rect.height });
      // console.log('📏 [PopupApp] Initial content measurement:', { width: Math.round(rect.width), height: Math.round(rect.height) });
    }

    return () => {
      observer.disconnect();
    };
  }, [isDebug]); // Re-observe if debug state changes

  useEffect(() => {
    const fetchConfig = async () => {
      if (window.electronAPI?.getConfig) {
        const result = await window.electronAPI.getConfig();
        if (result.success && result.config) {
          setIsDebug(result.config.debug);
        }
      }
    };
    fetchConfig();
  }, []);

  // Listen for tail position updates from main process
  useEffect(() => {
    let isFirstUpdate = true;

    const handleTailUpdate = (data: { attachmentSide: 'above' | 'below'; tailPosition: number }) => {
      // if (isDebug) console.log('[PopupApp] Received tail update event:', data);
      setAttachmentSide(data.attachmentSide);
      setTailPosition(data.tailPosition);
      if (isFirstUpdate) {
        // if (isDebug) console.log('[PopupApp] First tail update - setting tailReady true');
        setTailReady(true);
        isFirstUpdate = false;
      }
    };

    if (window.electronAPI?.onTailPositionUpdate) {
      const removeListener = window.electronAPI.onTailPositionUpdate(handleTailUpdate);
      return removeListener;
    }
  }, [isDebug]); // Re-subscribe if debug changes

  // Force resize after tail renders
  useEffect(() => {
    if (tailReady && contentRef.current) {
      const rect = contentRef.current.getBoundingClientRect();
      // if (isDebug) console.log('[PopupApp] Resizing after tail ready - size:', rect.width, 'x', rect.height);
      if (window.electronAPI?.setSize) {
        window.electronAPI.setSize(rect.width, rect.height);
      }
    }
  }, [tailReady, isDebug]);

  // Initial resize on mount
  useEffect(() => {
    const timeout = setTimeout(() => {
      if (contentRef.current) {
        const rect = contentRef.current.getBoundingClientRect();
        // if (isDebug) console.log('[PopupApp] Initial resize - size:', rect.width, 'x', rect.height);
        // console.log('📏 [PopupApp] Page dimensions on mount:', { width: Math.round(rect.width), height: Math.round(rect.height) });
        if (window.electronAPI?.setSize) {
          window.electronAPI.setSize(rect.width, rect.height);
        }
      }
    }, 100);
    return () => clearTimeout(timeout);
  }, []);

  // Additional resize trigger when attachmentSide changes (tail might add height)
  useEffect(() => {
    const timeout = setTimeout(() => {
      if (contentRef.current) {
        const rect = contentRef.current.getBoundingClientRect();
        // if (isDebug) console.log('[PopupApp] Resize after side change - size:', rect.width, 'x', rect.height);
        if (window.electronAPI?.setSize) {
          window.electronAPI.setSize(rect.width, rect.height);
        }
      }
    }, 150);
    return () => clearTimeout(timeout);
  }, [attachmentSide]);

  // Function to measure and print full document dimensions
  const measureAndPrintDocumentDimensions = () => {
    const measurements = {
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
      documentElement: {
        clientWidth: document.documentElement.clientWidth,
        clientHeight: document.documentElement.clientHeight,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
      },
      body: {
        clientWidth: document.body.clientWidth,
        clientHeight: document.body.clientHeight,
        scrollWidth: document.body.scrollWidth,
        scrollHeight: document.body.scrollHeight,
      },
      contentContainer: contentRef.current ? {
        width: contentRef.current.getBoundingClientRect().width,
        height: contentRef.current.getBoundingClientRect().height,
        scrollWidth: contentRef.current.scrollWidth,
        scrollHeight: contentRef.current.scrollHeight,
      } : null,
      totalRenderedDimensions: {
        width: Math.max(
          document.documentElement.scrollWidth,
          document.body.scrollWidth,
          contentRef.current?.scrollWidth || 0
        ),
        height: Math.max(
          document.documentElement.scrollHeight,
          document.body.scrollHeight,
          contentRef.current?.scrollHeight || 0
        ),
      },
    };

    if (window.electronAPI?.print) {
      window.electronAPI.print(measurements);
    }

    return measurements;
  };

  // Expose measurement function to window for easy access
  useEffect(() => {
    (window as any).measureAndPrintDocumentDimensions = measureAndPrintDocumentDimensions;
  }, [contentRef]);

  // Function to get window size from main process and print it
  const measureAndPrintWindowSize = async () => {
    if (window.electronAPI?.getPopupSize) {
      const result = await window.electronAPI.getPopupSize();
      if (result.success && result.size) {
        if (window.electronAPI?.print) {
          window.electronAPI.print({
            source: 'Electron Main Process',
            message: 'Actual Popup Window Size',
            size: result.size,
          });
        }
      } else {
        console.error('Failed to get popup window size:', result.error);
      }
    }
  };

  // Wait for the main process to signal that the popup is ready
  useEffect(() => {
    const removeListener = window.electronAPI?.onPopupReady(() => {
      console.log('[PopupApp] Received popup-is-ready signal from main process.');
      measureAndPrintDocumentDimensions();
      measureAndPrintWindowSize();
    });

    return () => {
      if (removeListener) {
        removeListener();
      }
    };
  }, []);

  const flexClass = "flex-col";

  return (
    <div
      ref={contentRef}
      className={`flex ${flexClass}`}
      style={{
        width: "fit-content",
        height: "fit-content",
      }}
    >
      {/* Render tail first when bubble is above */}
      {tailReady && attachmentSide === "above" && (
        <Tail attachmentSide={attachmentSide} tailPosition={tailPosition} />
      )}

      {/* Directly render the BasicCard without an extra container */}
      <BasicCard />

      {/* Render tail last when bubble is below */}
      {tailReady && attachmentSide === "below" && (
        <Tail attachmentSide={attachmentSide} tailPosition={tailPosition} />
      )}
    </div>
  );
};

export default PopupApp;

import React, { useEffect } from 'react';
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

const PopupPage: React.FC = () => {
  /**
   * SIZE MANAGEMENT STRATEGY FOR ELECTRON POPUP WINDOWS
   * 
   * To ensure cards display at their exact intended size:
   * 1. The wrapper div must use w-max to size itself to its content
   * 2. The Card component must have an explicit fixed width (e.g., w-[384px])
   * 3. The ResizeObserver monitors body dimensions and sends them to Electron
   * 4. Electron receives accurate dimensions and resizes the window accordingly
   */
  
  useEffect(() => {
    const updateSizeAndPosition = async () => {
      // STEP 1: Measure the actual rendered content dimensions
      // We use getBoundingClientRect() instead of scrollWidth/scrollHeight
      // because it provides accurate rendered dimensions including CSS transforms
      const contentRect = document.body.getBoundingClientRect();
      const contentWidth = contentRect.width;
      const contentHeight = contentRect.height;
      window.electronAPI.log(`Full content size: ${contentWidth}px width, ${contentHeight}px height`);
      
      // STEP 2: Tell Electron to resize the window to match the content
      // With useContentSize: true in PopupManager, these values represent
      // the web content area, not the entire window frame
      window.electronAPI.setSize(contentWidth, contentHeight);

      // STEP 3: Fetch and log positioning data for alignment
      const popupResult = await window.electronAPI.getPopupPosition();
      const bubbleResult = await window.electronAPI.getBubblePosition();

      if (popupResult.success && bubbleResult.success) {
        const popupPos = popupResult.position;
        const bubblePos = bubbleResult.position;
        
        window.electronAPI.log(`Popup position: x=${popupPos.x}, y=${popupPos.y}`);
        window.electronAPI.log(`Bubble position: x=${bubblePos.x}, y=${bubblePos.y}`);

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

    // Initial measurement with delay to ensure layout is complete
    const timeoutId = setTimeout(updateSizeAndPosition, 100);

    // ResizeObserver continuously monitors content size changes
    // This ensures the window resizes if card content dynamically changes
    const observer = new ResizeObserver(updateSizeAndPosition);
    observer.observe(document.body);

    return () => {
      clearTimeout(timeoutId);
      observer.disconnect();
    };
  }, []);

  return (
    /**
     * SIZING PATTERN FOR EXACT CARD DIMENSIONS
     * 
     * Wrapper: flex items-center justify-center p-0 w-max
     * - flex: enables flexbox layout
     * - items-center: vertically centers the card
     * - justify-center: horizontally centers the card
     * - p-0: removes all padding to get exact measurements
     * - w-max: CRITICAL - sizes wrapper to fit its content (the card)
     * 
     * Card: w-[384px]
     * - w-[384px]: CRITICAL - explicit fixed width (24rem = 384px)
     * - This prevents the card from being constrained by parent width
     * - Ensures predictable, exact dimensions
     * 
     * Result: The body will measure exactly to the card's size,
     * and Electron will receive precise dimensions for window sizing
     */
    <div className="flex items-center justify-center p-0 w-max">
      <Card className="w-[384px]">
        <CardHeader>
          <CardTitle>Login to your account</CardTitle>
          <CardDescription>
            Enter your email below to login to your account
          </CardDescription>
          <CardAction>
            <Button variant="link">Sign Up</Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          <form>
            <div className="flex flex-col gap-6">
              <div className="grid gap-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="m@example.com"
                  required
                />
              </div>
              <div className="grid gap-2">
                <div className="flex items-center">
                  <Label htmlFor="password">Password</Label>
                  <a
                    href="#"
                    className="ml-auto inline-block text-sm underline-offset-4 hover:underline"
                  >
                    Forgot your password?
                  </a>
                </div>
                <Input id="password" type="password" required />
              </div>
            </div>
          </form>
        </CardContent>
        <CardFooter className="flex-col gap-2">
          <Button type="submit" className="w-full">
            Login
          </Button>
          <Button variant="outline" className="w-full">
            Login with Google
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
};

export default PopupPage;

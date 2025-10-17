"""Configuration constants for UI Element Extractor."""

# IPC Configuration
IPC_PORT = 65432

# Timing Configuration (Optimized for performance and anti-lag)
# Faster typing updates for per-word payloads; trailing update remains conservative
WORD_UPDATE_DELAY = 0.05   # seconds - frequent updates while typing
REFLOW_UPDATE_DELAY = 2.0  # seconds
SCROLL_POLL_DELAY = 0.2  # seconds (increased to prevent mouse lag)

# Text Selection Configuration
MOUSE_DRAG_THRESHOLD = 0.2  # seconds - minimum time to consider it a drag
MOUSE_DRAG_DISTANCE = 5  # pixels - minimum distance to consider it a drag
DOUBLE_CLICK_THRESHOLD = 0.2  # seconds - max time between clicks for double-click

# Timing and throttling
STOP_TYPING_DELAY = 0.8  # seconds - wait before considering typing stopped
EXTRACTION_THROTTLE_DELAY = 1.0  # seconds - global cooldown for extractions to prevent spam clicks/selections and mouse lag
DOCUMENT_RANGE_ERROR_COOLDOWN = 2.0  # seconds - suppress repeated DocumentRange errors
MOUSE_DRAG_PROCESSING_DELAY = 2.0  # seconds - delay before processing drag events to prevent mouse lag

# Caching and error limits
MAX_CACHE_SIZE = 1000  # entries - limit cache to prevent memory leaks
ERROR_RATE_LIMIT = 5  # errors per second - rate limit logging

# Logging Configuration
LOGS_DIR = "logs"
ENABLE_DEBUG_LOGGING = False  # Set to True for full debug logs, False for errors only

# Editability Proof Configuration
REQUIRE_FOCUS_FOR_PROOF = True  # Require focus proof for editable classification
GEOMETRY_MIN_SIZE = {"w": 8, "h": 8}  # Minimum size to consider for editable elements
PROOF_CACHE_TTL_MS = 500  # Cache TTL for proof results
SETFOCUS_COOLDOWN_MS = 300  # Cooldown between SetFocus attempts per handle




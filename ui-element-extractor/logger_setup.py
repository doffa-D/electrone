"""Logging setup for UI Element Extractor."""

import logging
import os
from datetime import datetime
from config import LOGS_DIR, ENABLE_DEBUG_LOGGING

# Create logs directory if it doesn't exist
os.makedirs(LOGS_DIR, exist_ok=True)

# Setup logging with separate files for different levels
timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")

# Configure logging level based on configuration
log_level = logging.DEBUG if ENABLE_DEBUG_LOGGING else logging.ERROR
logging.basicConfig(
    level=log_level,
    format='%(asctime)s - %(levelname)s - %(name)s - %(filename)s:%(lineno)d - %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
    handlers=[logging.NullHandler()]  # Prevent root logger from outputting to console
)

# Silence verbose comtypes debug messages
logging.getLogger('comtypes').setLevel(logging.WARNING)

logger = logging.getLogger(__name__)

# Add console handler for ERROR level messages to stderr
console_handler = logging.StreamHandler()
console_handler.setLevel(logging.ERROR)
console_handler.setFormatter(logging.Formatter('%(asctime)s - ERROR - %(name)s - %(filename)s:%(lineno)d - %(message)s', datefmt='%H:%M:%S'))
logger.addHandler(console_handler)

# Create handlers based on configuration
handlers = []

# Always create error handler
error_handler = logging.FileHandler(os.path.join(LOGS_DIR, 'error.log'), encoding='utf-8', mode='w')
error_handler.setLevel(logging.ERROR)
error_handler.setFormatter(logging.Formatter('%(asctime)s - ERROR - %(name)s - %(filename)s:%(lineno)d - %(message)s'))
handlers.append(error_handler)

# Only create debug and info handlers if debug logging is enabled
if ENABLE_DEBUG_LOGGING:
    debug_handler = logging.FileHandler(os.path.join(LOGS_DIR, 'debug.log'), encoding='utf-8', mode='w')
    debug_handler.setLevel(logging.DEBUG)
    debug_handler.setFormatter(logging.Formatter('%(asctime)s - DEBUG - %(name)s - %(filename)s:%(lineno)d - %(message)s'))
    handlers.append(debug_handler)
    
    info_handler = logging.FileHandler(os.path.join(LOGS_DIR, 'info.log'), encoding='utf-8', mode='w')
    info_handler.setLevel(logging.INFO)
    info_handler.setFormatter(logging.Formatter('%(asctime)s - INFO - %(name)s - %(filename)s:%(lineno)d - %(message)s'))
    handlers.append(info_handler)

# Add handlers to logger
for handler in handlers:
    logger.addHandler(handler)


def get_logger(name):
    """Get a logger instance with the same configuration."""
    log = logging.getLogger(name)
    log.addHandler(console_handler)
    
    # Add handlers based on configuration
    for handler in handlers:
        log.addHandler(handler)
    
    return log

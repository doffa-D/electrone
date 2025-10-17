"""
Cython compilation setup for sensitive UI element extractor modules.
This compiles the most sensitive algorithms to C extensions for protection.
"""

from setuptools import setup
from Cython.Build import cythonize
import os

# ALL Python modules will be compiled to C extensions for maximum protection
SENSITIVE_MODULES = [
    "main.py",                 # Entry point and orchestration
    "ipc_server.py",           # IPC communication layer
    "event_handlers.py",       # Event handling logic
    "logger_setup.py",         # Logging configuration
    "com_utils.py",            # Utility functions
    "config.py",               # Configuration constants
    "text_extraction.py",      # Core text extraction algorithms
    "enriched_extraction.py",  # Advanced extraction logic
    "control_utils.py",        # UI control manipulation methods
    "text_selection.py",       # Text selection algorithms
    "text_insertion.py",       # Text insertion logic  
    # "scroll_detection.py",     # Scroll detection algorithms (removed)
    "text_chunking.py",        # Text processing algorithms
]

# Compiler directives for maximum optimization and protection
COMPILER_DIRECTIVES = {
    'language_level': 3,
    'boundscheck': False,      # Disable bounds checking for speed
    'wraparound': False,       # Disable negative indexing
    'cdivision': True,         # Use C division semantics
    'embedsignature': False,   # Don't embed function signatures
    'optimize.use_switch': True,
}

# Build configuration
def build_extensions():
    """Build Cython extensions for sensitive modules."""
    
    print("Compiling sensitive modules with Cython...")
    print(f"Working directory: {os.getcwd()}")
    
    # Verify all sensitive modules exist
    missing_modules = []
    for module in SENSITIVE_MODULES:
        if not os.path.exists(module):
            missing_modules.append(module)
    
    if missing_modules:
        print(f"Missing modules: {missing_modules}")
        return
    
    print(f"Found {len(SENSITIVE_MODULES)} sensitive modules to compile")
    
    # Create extension list
    extensions = cythonize(
        SENSITIVE_MODULES,
        compiler_directives=COMPILER_DIRECTIVES,
        build_dir="build",
        language_level=3
    )
    
    return extensions

if __name__ == "__main__":
    extensions = build_extensions()
    
    if extensions:
        setup(
            name="ui-element-extractor-core",
            ext_modules=extensions,
            zip_safe=False,
            python_requires=">=3.8",
        )
        
        print("Cython compilation completed!")
        print("Compiled modules (.pyd/.so files) are ready for production")
    else:
        print("Compilation failed - check module paths")

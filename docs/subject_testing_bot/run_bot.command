#!/bin/bash

# Get the directory where this script is located
DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
cd "$DIR"

clear
echo "=========================================="
echo "  Starting Braze Subject Testing Bot..."
echo "=========================================="
echo

# Check if uv is installed
if command -v uv &>/dev/null; then
    echo "⚡ Running with uv..."
    uv run braze_send_simple.py
# Check for python3
elif command -v python3 &>/dev/null; then
    # Check if requests is installed, if not try to install it
    if ! python3 -c "import requests" &>/dev/null; then
        echo "📦 'requests' library not found. Attempting to install..."
        python3 -m pip install requests
    fi
    python3 braze_send_simple.py
# Check for python
elif command -v python &>/dev/null; then
    if ! python -c "import requests" &>/dev/null; then
        echo "📦 'requests' library not found. Attempting to install..."
        python -m pip install requests
    fi
    python braze_send_simple.py
else
    echo "❌ Error: Python or uv is not installed or not in your PATH."
    echo "Please install Python 3 or uv (https://github.com/astral-sh/uv)."
    echo
    read -p "Press Enter to exit..."
fi

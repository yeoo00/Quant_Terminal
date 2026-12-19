#!/usr/bin/env bash
cd "$(dirname "$0")"
python3 -c "import pandas, numpy" 2>/dev/null || python3 -m pip install -U pandas numpy akshare
python3 app.py

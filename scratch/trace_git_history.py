import subprocess
import re

# Run git log -p js/note.js and capture the output
try:
    output = subprocess.check_output(["git", "log", "-p", "js/note.js"], cwd=r"c:\Users\tommy\OneDrive\AI Studio\白板").decode('utf-8', errors='ignore')
    # Let's search for changes to the rotation assignment line
    lines = output.split('\n')
    print("Searching note.js git history for rotation edits:")
    context = []
    in_commit = False
    commit_hash = ""
    for line in lines:
        if line.startswith("commit "):
            commit_hash = line.strip()
        if line.startswith("@@"):
            in_commit = True
        if in_commit:
            if "rotation" in line and (line.startswith("+") or line.startswith("-")):
                print(f"\n{commit_hash}")
                print(line)
except Exception as e:
    print(f"Error: {e}")

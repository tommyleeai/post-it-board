import subprocess

try:
    output = subprocess.check_output(["git", "log", "-S", "rotation", "-p", "js/note.js"], cwd=r"c:\Users\tommy\OneDrive\AI Studio\白板").decode('utf-8', errors='ignore')
    print("=== Note.js Rotation Changes in History ===")
    lines = output.split('\n')
    commit = ""
    for line in lines:
        if line.startswith("commit "):
            commit = line.strip()
        if "rotation = " in line or "yNote.set('rotation'" in line:
            print(f"{commit}: {line}")
except Exception as e:
    print(f"Error: {e}")

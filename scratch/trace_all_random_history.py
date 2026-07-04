import subprocess

try:
    # Search all git commits for changes containing "rotation" and "Math.random"
    output = subprocess.check_output(["git", "log", "-G", "Math.random", "-p"], cwd=r"c:\Users\tommy\OneDrive\AI Studio\白板").decode('utf-8', errors='ignore')
    print("=== Historical math.random changes ===")
    lines = output.split('\n')
    commit = ""
    for line in lines:
        if line.startswith("commit "):
            commit = line.strip()
        if "rotation" in line and "Math.random" in line and (line.startswith("+") or line.startswith("-")):
            print(f"{commit}: {line}")
except Exception as e:
    print(f"Error: {e}")

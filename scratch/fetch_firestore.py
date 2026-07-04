import urllib.request
import json

# Firestore REST API URL for boards/test/notes
url = "https://firestore.googleapis.com/v1/projects/tommylee-ai/databases/(default)/documents/boards/test/notes"

try:
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req) as response:
        data = json.loads(response.read().decode('utf-8'))
        print("Successfully fetched notes from Firestore for board 'test':")
        documents = data.get('documents', [])
        print(f"Found {len(documents)} documents.")
        for doc in documents:
            name = doc.get('name', '')
            fields = doc.get('fields', {})
            # Extract basic info
            note_id = name.split('/')[-1]
            note_type = fields.get('type', {}).get('stringValue', 'unknown')
            color = fields.get('color', {}).get('stringValue', '')
            content = fields.get('content', {}).get('stringValue', '')
            rotation = fields.get('rotation', {}).get('doubleValue', fields.get('rotation', {}).get('integerValue', 'N/A'))
            
            print(f"\nNote ID: {note_id}")
            print(f"Type: {note_type}")
            print(f"Rotation: {rotation}")
            print(f"Content preview: {content[:100]}...")
            
            # Print all fields for debug
            print("All fields:")
            for k, v in fields.items():
                print(f"  {k}: {v}")
except Exception as e:
    print(f"Error fetching from Firestore: {e}")

from PIL import Image
import os

img_path = r"C:\Users\tommy\.gemini\antigravity\brain\9a49414f-5e8c-42c7-8f3d-9f23cd00fc08\media__1783028251869.png"
if not os.path.exists(img_path):
    img_path = r"C:\Users\tommy\.gemini\antigravity\brain\9a49414f-5e8c-42c7-8f3d-9f23cd00fc08\media__1783027779796.png"

img = Image.open(img_path)
w, h = img.size
rgb_img = img.convert('RGB')

# Let's print the actual min_x (leftmost white pixel) for some Y values
print("Leftmost white pixel (R,G,B > 240) at selected Y coordinates:")
for y in range(240, 560, 40):
    xs = []
    for x in range(w):
        r, g, b = rgb_img.getpixel((x, y))
        if r > 240 and g > 240 and b > 240:
            xs.append(x)
    if xs:
        # Also print the color at that pixel and surrounding pixels to make sure it's the card
        min_x = min(xs)
        color = rgb_img.getpixel((min_x, y))
        print(f"  Y = {y}: min_x = {min_x} (color={color})")
    else:
        print(f"  Y = {y}: No white pixels")

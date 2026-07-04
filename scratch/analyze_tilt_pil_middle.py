from PIL import Image
import os
import math

img_path = r"C:\Users\tommy\.gemini\antigravity\brain\9a49414f-5e8c-42c7-8f3d-9f23cd00fc08\media__1783028251869.png"
if not os.path.exists(img_path):
    img_path = r"C:\Users\tommy\.gemini\antigravity\brain\9a49414f-5e8c-42c7-8f3d-9f23cd00fc08\media__1783027779796.png"

img = Image.open(img_path)
w, h = img.size
rgb_img = img.convert('RGB')

# Let's collect white pixels, but restrict y to the middle section (e.g., 250 to 550)
# to completely avoid the tape at the top and the curl/shadow at the bottom.
white_pixels = []
y_start = int(h * 0.3)  # around 240
y_end = int(h * 0.7)    # around 550

for y in range(y_start, y_end):
    for x in range(w):
        r, g, b = rgb_img.getpixel((x, y))
        if r > 240 and g > 240 and b > 240:
            white_pixels.append((x, y))

# Group by y
row_pixels = {}
for x, y in white_pixels:
    if y not in row_pixels:
        row_pixels[y] = []
    row_pixels[y].append(x)

left_edge_points = []
right_edge_points = []

all_y = sorted(row_pixels.keys())
for y in all_y:
    xs = row_pixels[y]
    left_edge_points.append((min(xs), y))
    right_edge_points.append((max(xs), y))

def fit_line_x_of_y(points):
    N = len(points)
    sum_x = sum(p[0] for p in points)
    sum_y = sum(p[1] for p in points)
    sum_xy = sum(p[0]*p[1] for p in points)
    sum_y2 = sum(p[1]**2 for p in points)
    
    denom = (N * sum_y2 - sum_y**2)
    if denom == 0:
        return 0, 0
    a = (N * sum_xy - sum_x * sum_y) / denom
    b = (sum_x - a * sum_y) / N
    return a, b

a_left, b_left = fit_line_x_of_y(left_edge_points)
tilt_left_deg = math.degrees(math.atan(a_left))

a_right, b_right = fit_line_x_of_y(right_edge_points)
tilt_right_deg = math.degrees(math.atan(a_right))

print(f"--- Middle Section Analysis (Y: {y_start} to {y_end}) ---")
print(f"Left edge tilt: {tilt_left_deg:.2f}°")
print(f"Right edge tilt: {tilt_right_deg:.2f}°")
print(f"Average tilt: {(tilt_left_deg + tilt_right_deg)/2:.2f}°")

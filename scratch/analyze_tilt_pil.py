from PIL import Image
import os
import math

img_path = r"C:\Users\tommy\.gemini\antigravity\brain\9a49414f-5e8c-42c7-8f3d-9f23cd00fc08\media__1783028251869.png"
if not os.path.exists(img_path):
    img_path = r"C:\Users\tommy\.gemini\antigravity\brain\9a49414f-5e8c-42c7-8f3d-9f23cd00fc08\media__1783027779796.png"

print(f"Loading image from: {img_path}")
try:
    img = Image.open(img_path)
except Exception as e:
    print(f"Error loading image: {e}")
    exit(1)

w, h = img.size
print(f"Image dimensions: {w}x{h}")

# Convert image to RGB
rgb_img = img.convert('RGB')

# Let's find pixels belonging to the white card.
# The card is white, so R, G, B values are high, say > 240.
# We will scan rows and columns to find the boundaries of the white card.
white_pixels = []
for y in range(h):
    for x in range(w):
        r, g, b = rgb_img.getpixel((x, y))
        if r > 240 and g > 240 and b > 240:
            white_pixels.append((x, y))

print(f"Found {len(white_pixels)} white pixels")

if not white_pixels:
    print("No white pixels found with threshold > 240. Trying threshold > 220...")
    for y in range(h):
        for x in range(w):
            r, g, b = rgb_img.getpixel((x, y))
            if r > 220 and g > 220 and b > 220:
                white_pixels.append((x, y))
    print(f"Found {len(white_pixels)} white pixels with threshold > 220")

if not white_pixels:
    print("Could not find white card.")
    exit(1)

# Let's find the left-most pixel for each row in the card to trace the left edge.
# Also the right-most pixel for each row in the card to trace the right edge.
# We only want rows that are fully within the main vertical body of the card.
# Let's group white pixels by row
row_pixels = {}
for x, y in white_pixels:
    if y not in row_pixels:
        row_pixels[y] = []
    row_pixels[y].append(x)

left_edge_points = []
right_edge_points = []

# Filter out rows that are too short (noise or tape at top, or curling at bottom)
all_y = sorted(row_pixels.keys())
# Let's find the max width of rows
max_width = 0
for y in all_y:
    xs = row_pixels[y]
    width = max(xs) - min(xs)
    if width > max_width:
        max_width = width

print(f"Max row width: {max_width} px")

for y in all_y:
    xs = row_pixels[y]
    min_x = min(xs)
    max_x = max(xs)
    width = max_x - min_x
    
    # We want rows that have a width close to the main body width
    # Say, between 80% and 100% of max_width, to avoid the tape or curled corners
    if 0.8 * max_width <= width <= max_width:
        # Also avoid the top and bottom 10% rows of the card to get a clean straight edge
        left_edge_points.append((min_x, y))
        right_edge_points.append((max_x, y))

# Let's perform a linear regression on the left edge points to find the slope (dx/dy or dy/dx)
# Since the left edge is close to vertical, it's better to express x as a function of y: x = a * y + b
# Then dy/dx = 1/a. The angle with vertical is arctan(a).
# a = (N*sum(x*y) - sum(x)*sum(y)) / (N*sum(y^2) - (sum(y))^2)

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

# Let's do this for left edge
a_left, b_left = fit_line_x_of_y(left_edge_points)
# The tilt angle from vertical is arctan(a)
tilt_left_rad = math.atan(a_left)
tilt_left_deg = math.degrees(tilt_left_rad)

# Let's do this for right edge
a_right, b_right = fit_line_x_of_y(right_edge_points)
tilt_right_rad = math.atan(a_right)
tilt_right_deg = math.degrees(tilt_right_rad)

print(f"Left edge: x = {a_left:.4f} * y + {b_left:.2f}")
print(f"Left edge tilt from vertical: {tilt_left_deg:.2f}° (negative means tilted to left/counterclockwise)")

print(f"Right edge: x = {a_right:.4f} * y + {b_right:.2f}")
print(f"Right edge tilt from vertical: {tilt_right_deg:.2f}° (negative means tilted to left/counterclockwise)")

# Let's calculate the average tilt
avg_tilt = (tilt_left_deg + tilt_right_deg) / 2
print(f"Average tilt: {avg_tilt:.2f}°")

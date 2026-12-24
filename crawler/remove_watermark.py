import cv2
import numpy as np

src = r'C:\Users\Landis\Pictures\微信图片_20261222135907_12_198.png'
dst = r'C:\Users\Landis\Desktop\Sigma_Plus\crawler\watermark_removed.png'
with open(src, 'rb') as f:
    im = cv2.imdecode(np.frombuffer(f.read(), np.uint8), cv2.IMREAD_COLOR)
mask = np.zeros(im.shape[:2], np.uint8)
cv2.rectangle(mask, (1090, 1705), (1335, 1785), 255, -1)
out = cv2.inpaint(im, mask, 7, cv2.INPAINT_TELEA)
ok, buf = cv2.imencode('.png', out)
with open(dst, 'wb') as f:
    f.write(buf.tobytes())
print(im.shape, dst)

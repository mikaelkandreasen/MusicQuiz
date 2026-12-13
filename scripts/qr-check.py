"""Kontrollerer QR-generatoren mod OpenCV: python3 scripts/qr-check.py"""
import subprocess, json, sys, io, random, string
import cv2, numpy as np
from PIL import Image
try:
    import cairosvg
except Exception:
    cairosvg = None

strings = ["https://musicquiz.saem.dk/j/ABC123", "x", "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
           "https://musicquiz.saem.dk/t/" + "aB3_-xYz0123456789abcd"]
random.seed(7)
for n in (10, 30, 62, 84, 106, 122, 152, 180, 200):
    strings.append(''.join(random.choice(string.ascii_letters + string.digits + ':/._-') for _ in range(n)))
js = "const q=require('./server/qr.js');const s=JSON.parse(process.argv[1]);console.log(JSON.stringify(s.map(t=>{const r=q.encodeMatrix(t);return {size:r.size,m:r.m,mask:r.mask}})))"
out = subprocess.check_output(['node', '-e', js, json.dumps(strings)], text=True)
res = json.loads(out)
det = cv2.QRCodeDetector()
bad = 0
for text, r in zip(strings, res):
    size = r['size']; scale = 8; q = 4
    img = np.full(((size + 2*q)*scale, (size + 2*q)*scale), 255, np.uint8)
    for y in range(size):
        for x in range(size):
            if r['m'][y][x]:
                img[(y+q)*scale:(y+q+1)*scale, (x+q)*scale:(x+q+1)*scale] = 0
    val, pts, _ = det.detectAndDecode(img)
    ok = val == text
    bad += 0 if ok else 1
    print('OK ' if ok else 'FEJL', 'v%d' % ((size-17)//4), len(text), 'tegn', 'maske', r['mask'], '' if ok else repr(val[:30]))
sys.exit(1 if bad else 0)

import sys, subprocess, os
import numpy as np
from PIL import Image, ImageFilter
CHARS = [('deepseek', 'tide'), ('gpt', 'dragon'), ('claude', 'sun'), ('qwen', 'fan'), ('gemini', 'star'), ('kimi', 'moon'), ('grok', 'crown'), ('glm', 'fox')]
FACE = {k: (56, 272, 292, 508) for k, _ in CHARS}
FACE['deepseek'] = (76, 258, 268, 450)
FACE['gpt'] = (56, 284, 292, 520)
H = int(sys.argv[1]) if len(sys.argv) > 1 else 960
Q = sys.argv[2] if len(sys.argv) > 2 else '80'


# 卡面浅色底纹残留（头发缝隙、身后的光晕），坐标按 800 像素高的成图给出
KEYS = {
    'sun': [((18, 262, 132, 412), 212, 48)],
    'star': [((30, 60, 138, 166), 170, 95), ((30, 166, 104, 300), 170, 95), ((100, 158, 127, 278), 196, 70), ((136, 100, 152, 172), 238, 14)],
}
def clean(cid, img, H):
    a = np.asarray(img).astype(np.float32)
    rgb, al = a[..., :3], a[..., 3]
    f = H / 800
    for (x0, y0, x1, y1), bright, sat in KEYS.get(cid, []):
        x0, y0, x1, y1 = [round(v * f) for v in (x0, y0, x1, y1)]
        r = rgb[y0:y1, x0:x1]
        light = (r.mean(axis=2) > bright) & ((r.max(axis=2) - r.min(axis=2)) < sat)
        al[y0:y1, x0:x1][light] = 0
    import sys as _s; _s.path.insert(0, 'tools')
    from components import components
    small = np.asarray(Image.fromarray(al.astype(np.uint8), 'L').resize((img.size[0] // 2, img.size[1] // 2))) > 100
    lab, st = components(small)
    if len(st) > 1:
        big = max(st, key=lambda s: s[1])[0]
        keep = np.asarray(Image.fromarray(((lab == big) * 255).astype(np.uint8), 'L').resize(img.size, Image.NEAREST).filter(ImageFilter.MaxFilter(5))) > 0
        al = np.where(keep, al, 0)
    m = Image.fromarray(al.astype(np.uint8), 'L').filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.5))
    al = np.minimum(al, np.asarray(m).astype(np.float32))
    return Image.fromarray(np.dstack([rgb, al]).astype(np.uint8), 'RGBA')

def fill(a, box, ref):
    """把文字区域涂成周围的底色（ref 为取色区域）"""
    x0, y0, x1, y1 = ref
    col = np.median(a[y0:y1, x0:x1].reshape(-1, 3), axis=0)
    x0, y0, x1, y1 = box
    a[y0:y1, x0:x1] = col

for src, cid in CHARS:
    im = np.asarray(Image.open(f'card/{src}.png').convert('RGB')).astype(np.float32)
    m = np.asarray(Image.open(f'mask/{src}-1.png').convert('L').resize((im.shape[1], im.shape[0]))).astype(np.float32) / 255
    if src == 'deepseek':
        m[:475, :250] = 0  # 去掉卡面左上角的头像小图
    if src == 'glm':
        fill(im, (552, 694, 583, 752), (556, 672, 579, 690))  # 腰间飘带上的英文字样
        fill(im, (460, 406, 515, 431), (470, 434, 505, 444))  # 书封上的英文字样
    bgc = np.median(im[m < 0.02].reshape(-1, 3), axis=0)
    a = np.clip((m - 0.1) / 0.9, 0, 1)
    # 去白边：半透明像素按估计的浅色底反推前景色
    k = (a > 0.02) & (a < 0.98)
    aa = np.maximum(a, 0.25)[..., None]
    un = (im - (1 - aa) * bgc) / aa
    im = np.where(k[..., None], np.clip(un, 0, 255), im)
    ys, xs = np.where(a > 0.02)
    p = 6
    x0, y0, x1, y1 = max(xs.min() - p, 0), max(ys.min() - p, 0), min(xs.max() + p + 1, im.shape[1]), min(ys.max() + p + 1, im.shape[0])
    rgba = np.dstack([im, a * 255]).astype(np.uint8)[y0:y1, x0:x1]
    img = Image.fromarray(rgba, 'RGBA')
    if img.size[1] > H:
        img = img.resize((round(img.size[0] * H / img.size[1]), H), Image.LANCZOS)
    img = clean(cid, img, H)
    img.save(f'out/{cid}.png')
    subprocess.run(['cwebp', '-quiet', '-q', Q, '-alpha_q', '85', '-m', '6', '-sharp_yuv', f'out/{cid}.png', '-o', f'out/{cid}.webp'], check=True)
    face = Image.open(f'card/{src}.png').convert('RGB').crop(FACE[src]).resize((192, 192), Image.LANCZOS)
    face.save(f'out/{cid}-face.png')
    subprocess.run(['cwebp', '-quiet', '-q', '82', '-m', '6', f'out/{cid}-face.png', '-o', f'out/{cid}-face.webp'], check=True)
    print(cid, img.size, os.path.getsize(f'out/{cid}.webp'), os.path.getsize(f'out/{cid}-face.webp'))

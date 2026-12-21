"""3D 角色模型压缩（v3.3.0）：把混元 3D 导出的带贴图 GLB 压成适合网页加载的大小，外形和 UV 不变。
- 贴图：底色 2048 px webp 有损（质量 84），金属粗糙度、法线贴图缩到 1024 px。
- 顶点：位置存 16 位整数（以包围盒中心为原点，节点的平移和缩放负责还原，误差约 0.01 毫米），
  法线 8 位、UV 16 位（KHR_mesh_quantization，three.js 原生支持，不用额外的解码库）；索引改 16 位。
- 保留原文件的 asset 信息，并在 asset.extras.AIGC 写明这是 AI 生成的模型（混元 3D 服务协议要求标明）。
- 只处理「一个网格、一个材质、节点没有变换」的文件，也就是混元导出的格式；别的文件会在断言处停下。
- 需要 Python 3、numpy 和 Pillow；只在制作素材时用，运行服务器不需要。
用法：python3 art-src/tools/glb_slim.py 混元导出.glb public/assets/3d/models/<角色id>.glb [底色贴图边长=2048]
"""
import io, json, struct, sys
import numpy as np
from PIL import Image

src, dst = sys.argv[1], sys.argv[2]
BASE_SIZE = int(sys.argv[3]) if len(sys.argv) > 3 else 2048
raw = open(src, 'rb').read()
magic, ver, _ = struct.unpack('<4sII', raw[:12])
assert magic == b'glTF' and ver == 2
off, chunks = 12, []
while off < len(raw):
    ln, typ = struct.unpack('<I4s', raw[off:off + 8])
    chunks.append((typ, raw[off + 8: off + 8 + ln]))
    off += 8 + ln
j = json.loads(chunks[0][1])
binc = chunks[1][1]
bv, acc = j['bufferViews'], j['accessors']
assert len(j['meshes']) == 1 and len(j['meshes'][0]['primitives']) == 1 and len(j['nodes']) == 1
assert not any(k in j['nodes'][0] for k in ('matrix', 'rotation', 'scale', 'translation'))

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}

def read(ai):
    a = acc[ai]; v = bv[a['bufferView']]
    dt = np.dtype(CT[a['componentType']]); n = NC[a['type']]
    start = v.get('byteOffset', 0) + a.get('byteOffset', 0)
    stride = v.get('byteStride', dt.itemsize * n)
    out = np.empty((a['count'], n), dt)
    for r in range(a['count']):
        out[r] = np.frombuffer(binc, dt, n, start + r * stride)
    return out if stride != dt.itemsize * n else np.frombuffer(binc, dt, a['count'] * n, start).reshape(-1, n)

prim = j['meshes'][0]['primitives'][0]
A = prim['attributes']
pos = read(A['POSITION']).astype(np.float64)
nor = read(A['NORMAL']).astype(np.float64)
uv = read(A['TEXCOORD_0']).astype(np.float64)
idx = read(prim['indices']).reshape(-1)
nv = len(pos)
assert idx.max() < 65535 and uv.min() >= -1e-4 and uv.max() <= 1 + 1e-4

# 位置：以包围盒中心为原点，统一缩放到 [-1,1]，存 normalized int16；节点的 translation/scale 负责还原
lo, hi = pos.min(0), pos.max(0)
center = (lo + hi) / 2
half = float((hi - lo).max() / 2)
qp = np.clip(np.round((pos - center) / half * 32767), -32767, 32767).astype(np.int16)
qp4 = np.zeros((nv, 4), np.int16); qp4[:, :3] = qp                       # 每个顶点 8 字节对齐
nl = np.linalg.norm(nor, axis=1, keepdims=True); nl[nl == 0] = 1
qn = np.zeros((nv, 4), np.int8); qn[:, :3] = np.clip(np.round(nor / nl * 127), -127, 127)
qt = np.clip(np.round(np.clip(uv, 0, 1) * 65535), 0, 65535).astype(np.uint16)
qi = idx.astype(np.uint16)
err = np.abs(qp.astype(np.float64) / 32767 * half + center - pos).max()
print(f'pos max err {err * 1000:.4f} mm, half-extent {half:.3f} m')

# 贴图
pbr = j['materials'][0].get('pbrMetallicRoughness', {})
def img_of(tinfo):
    t = j['textures'][tinfo['index']]
    return t['source'] if 'source' in t else t['extensions']['EXT_texture_webp']['source']
plan = {}
if 'baseColorTexture' in pbr: plan[img_of(pbr['baseColorTexture'])] = ('base', BASE_SIZE, 84)
if 'metallicRoughnessTexture' in pbr: plan[img_of(pbr['metallicRoughnessTexture'])] = ('mr', 1024, 80)
if 'normalTexture' in j['materials'][0]: plan[img_of(j['materials'][0]['normalTexture'])] = ('normal', 1024, 90)
images = []
for i, im_meta in enumerate(j['images']):
    v = bv[im_meta['bufferView']]
    data = binc[v.get('byteOffset', 0): v.get('byteOffset', 0) + v['byteLength']]
    if i in plan:
        name, size, q = plan[i]
        im = Image.open(io.BytesIO(data)); im.load(); w0, h0 = im.size
        im = im.convert('RGB')
        if max(im.size) > size:
            im = im.resize((size, round(h0 * size / w0)), Image.LANCZOS)
        o = io.BytesIO(); im.save(o, format='WEBP', quality=q, method=6); data = o.getvalue()
        print(f'{name}: {w0}x{h0} {v["byteLength"] // 1024} KB -> {im.size[0]}x{im.size[1]} {len(data) // 1024} KB')
    images.append(data)

# 重建 bufferViews / accessors / BIN
parts, views = [], []
def add_view(b, target=None, stride=None):
    pos_ = sum(len(p) for p in parts)
    pad = (-pos_) % 4
    if pad: parts.append(b'\0' * pad); pos_ += pad
    v = {'buffer': 0, 'byteOffset': pos_, 'byteLength': len(b)}
    if target: v['target'] = target
    if stride: v['byteStride'] = stride
    parts.append(b); views.append(v); return len(views) - 1
accs = []
def add_acc(view, ctype, count, typ, normalized=False, mn=None, mx=None):
    a = {'bufferView': view, 'componentType': ctype, 'count': count, 'type': typ}
    if normalized: a['normalized'] = True
    if mn is not None: a['min'], a['max'] = mn, mx
    accs.append(a); return len(accs) - 1
a_pos = add_acc(add_view(qp4.tobytes(), 34962, 8), 5122, nv, 'VEC3', True, qp.min(0).tolist(), qp.max(0).tolist())
a_nor = add_acc(add_view(qn.tobytes(), 34962, 4), 5120, nv, 'VEC3', True)
a_uv = add_acc(add_view(qt.tobytes(), 34962, 4), 5123, nv, 'VEC2', True)
a_idx = add_acc(add_view(qi.tobytes(), 34963), 5123, len(qi), 'SCALAR', False, [int(qi.min())], [int(qi.max())])
for i, data in enumerate(images):
    j['images'][i]['bufferView'] = add_view(data)
prim['attributes'] = {'POSITION': a_pos, 'NORMAL': a_nor, 'TEXCOORD_0': a_uv}
prim['indices'] = a_idx
j['accessors'], j['bufferViews'] = accs, views
j['nodes'][0]['translation'] = center.tolist()
j['nodes'][0]['scale'] = [half, half, half]
for k in ('extensionsUsed', 'extensionsRequired'):
    j[k] = sorted(set(j.get(k, [])) | {'KHR_mesh_quantization'})
j['asset'].setdefault('extras', {})['AIGC'] = (
    'AI-generated 3D model (Tencent Hunyuan 3D, v3.6) made from CYBER ARENA character art; '
    'textures re-encoded and vertices quantized for the web. See assets/3d/SOURCES.md.')
newbin = b''.join(parts); newbin += b'\0' * ((-len(newbin)) % 4)
j['buffers'] = [{'byteLength': len(newbin)}]
js = json.dumps(j, ensure_ascii=False, separators=(',', ':')).encode('utf-8'); js += b' ' * ((-len(js)) % 4)
out = struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(newbin))
out += struct.pack('<I4s', len(js), b'JSON') + js + struct.pack('<I4s', len(newbin), b'BIN\0') + newbin
open(dst, 'wb').write(out)
print(f'verts {nv}, tris {len(qi) // 3}; total {len(raw) // 1024} KB -> {len(out) // 1024} KB')

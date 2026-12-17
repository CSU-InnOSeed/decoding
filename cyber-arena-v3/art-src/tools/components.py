import numpy as np
from collections import deque
def components(binary):
    """4-连通分量：返回 label 图和每个分量的面积、外框"""
    h, w = binary.shape
    lab = np.zeros((h, w), np.int32)
    stats = []
    n = 0
    for y0 in range(h):
        row = binary[y0]
        for x0 in np.flatnonzero(row & (lab[y0] == 0)):
            if lab[y0, x0]:
                continue
            n += 1
            q = deque([(y0, x0)])
            lab[y0, x0] = n
            area = 0; x1 = x2 = x0; y1 = y2 = y0
            while q:
                y, x = q.popleft()
                area += 1
                x1 = min(x1, x); x2 = max(x2, x); y1 = min(y1, y); y2 = max(y2, y)
                for yy, xx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                    if 0 <= yy < h and 0 <= xx < w and binary[yy, xx] and not lab[yy, xx]:
                        lab[yy, xx] = n
                        q.append((yy, xx))
            stats.append((n, area, (x1, y1, x2, y2)))
    return lab, stats

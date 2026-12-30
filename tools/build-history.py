"""Bakes the Mueller et al. (2019) plate model (250-0 Ma) into data/history.bin.gz.

Input: the gplately repository checkout, which bundles the model files.
Needs: pip install pygplates numpy pillow h5py
Usage: python3 tools/build-history.py <gplately-checkout> <cache-dir>

File layout (little endian, gzipped):
  u32 headerLength, JSON header, then
  f32 quat[frames][251][4]   present-day -> time rotations (x,y,z,w; y = north)
  u8  blocks[512][1024]      continental block -> frame index (255 = ocean), present-day coordinates
  u8  mosaic[126][512][1024] plate mosaic -> frame index, every 2 Myr from 0 to 250 Ma
  u8  age[512][1024]         observed sea-floor age today in Myr (255 = none)
"""
import sys, os, glob, json, gzip, struct, collections, math
import numpy as np, pygplates as pg, h5py
from PIL import Image, ImageDraw
from multiprocessing import Pool

SRC = sys.argv[1] + '/Notebooks/NotebookFiles/'; cache = sys.argv[2]
M = SRC + 'Muller_etal_2019_PlateMotionModel_v2.0_Tectonics/'
W, H, TMAX, DT = 1024, 512, 250, 2
rot = pg.RotationModel(sorted(glob.glob(M + '*.rot')))
topo = [f for f in sorted(glob.glob(M + '*.gpml')) if 'Inactive' not in f and 'Paleozoic' not in f]
wrap = pg.DateLineWrapper(0.0)

def quat(pid, t):
    pole, ang = rot.get_rotation(float(t), pid).get_euler_pole_and_angle()
    x, y, z = pole.to_xyz(); s = math.sin(ang/2)
    return (x*s, z*s, -y*s, math.cos(ang/2))

def draw(d, poly, val):
    for ring in wrap.wrap(poly):
        pts = [((p.get_longitude()+180)/360*W, (90-p.get_latitude())/180*H) for p in ring.get_exterior_points()]
        if len(pts) > 2: d.polygon(pts, fill=val)

def fill(P, none):
    while (P == none).any():
        before = (P == none).sum()
        for q in (np.roll(P, 1, 1), np.roll(P, -1, 1), np.vstack([P[:1], P[:-1]]), np.vstack([P[1:], P[-1:]])):
            P = np.where(P == none, q, P)
        if (P == none).sum() == before: break
    return P

# --- rasterise ids ------------------------------------------------------
def slices(ts):
    out = {}; feats = [pg.FeatureCollection(f) for f in topo]
    for t in ts:
        r = []; pg.resolve_topologies(feats, rot, r, float(t))
        im = Image.new('I', (W, H), -1); d = ImageDraw.Draw(im)
        b = [(x.get_resolved_geometry().get_area(), x.get_feature().get_reconstruction_plate_id(), x.get_resolved_geometry())
             for x in r if isinstance(x, pg.ResolvedTopologicalBoundary)]
        for a, pid, g in sorted(b, key=lambda z: -z[0]): draw(d, g, pid)
        out[t] = fill(np.asarray(im).astype(int), -1)
    return out

npz = cache + '/mosaic.npz'
if not os.path.exists(npz):
    ts = list(range(0, TMAX+1, DT)); mos = {}
    with Pool(4) as pool:
        for part in pool.imap_unordered(slices, [ts[k::16] for k in range(16)]): mos.update(part); print(len(mos), flush=True)
    np.savez_compressed(npz, **{str(t): mos[t] for t in ts})
z = np.load(npz); mos = {int(k): z[k] for k in z.files}

im = Image.new('I', (W, H), -1); d = ImageDraw.Draw(im); polys = []
for f in pg.FeatureCollection(SRC + 'Global_EarthByte_GeeK07_COB_Terranes_2019_v2.gpml'):
    for g in f.get_geometries():
        try: p = pg.PolygonOnSphere(g)
        except Exception: continue
        polys.append((p.get_area(), f.get_reconstruction_plate_id(), p))
for a, pid, p in sorted(polys, key=lambda t: -t[0]): draw(d, p, pid)
blocks = np.asarray(im).astype(int)

# --- cluster ids that move together into rigid frames ----------------------
wlat = np.cos((0.5-(np.arange(H)+.5)/H)*np.pi)[:, None]*np.ones((1, W)); cell = (math.pi*6371/H)**2/1e6*wlat
# the West African craton polygon carries a stand-alone id with no useful rotation; it belongs to NW Africa
la2 = 90-(np.arange(H)+.5)/H*180; lo2 = (np.arange(W)+.5)/W*360-180
wa = (la2[:, None] > 3) & (la2[:, None] < 33) & (lo2[None] > -18) & (lo2[None] < 14); blocks[wa & (blocks >= 0)] = 714
areaB = collections.Counter(); areaM = collections.Counter(); life = collections.defaultdict(list)
for i in np.unique(blocks):
    if i >= 0: areaB[i] = cell[blocks == i].sum()
for t in mos:
    for i in np.unique(mos[t]):
        a = cell[mos[t] == i].sum(); areaM[i] = max(areaM[i], a); life[i].append(t)
times = np.arange(0, TMAX+1, 5)
yy, xx = np.mgrid[0:H, 0:W]; la = (0.5-(yy+.5)/H)*np.pi; lo = ((xx+.5)/W*2-1)*np.pi
XYZ = np.stack([np.cos(la)*np.cos(lo), np.sin(la), -np.cos(la)*np.sin(lo)], -1)
ids = set(areaB) | set(areaM)
Q = {i: np.array([quat(i, t) for t in times]) for i in ids}
def qrot(q, v):
    u = q[..., :3]; c = np.cross(u, v); return v + 2*(q[..., 3:]*c + np.cross(u, c))
def centre(i):
    if areaB.get(i, 0) > 0: m = blocks == i; c = (XYZ[m]*wlat[m][:, None]).sum(0); return c/np.linalg.norm(c), times
    ts = life[i]; c = 0
    t = ts[len(ts)//2]; m = mos[t] == i; c = (XYZ[m]*wlat[m][:, None]).sum(0); c /= np.linalg.norm(c)
    q = np.array(quat(i, t)); return qrot(q*[-1, -1, -1, 1], c), np.array([x for x in times if ts[0]-3 <= x <= ts[-1]+3])
C = {i: centre(i) for i in ids}
def dist(i, j):  # rms separation (km) if i's crust rode on frame j instead
    c, ts = C[i]; k = (ts/5).astype(int); 
    if len(k) == 0: return 0
    a = qrot(Q[i][k], c); b = qrot(Q[j][k], c); b0 = qrot(Q[j][k[:1]], c); a0 = qrot(Q[i][k[:1]], c)
    if areaB.get(i, 0) > 0: return 6371*np.sqrt(((a-b)**2).sum(-1).mean())
    return 6371*np.sqrt((((a-a0)-(b-b0))**2).sum(-1).mean())
LIMIT = 63
size = {i: areaB.get(i, 0)*4 + areaM.get(i, 0) for i in ids}
order = sorted(ids, key=lambda i: -size[i])
frames = []; parent = {}
for i in order:
    best = min(frames, key=lambda j: dist(i, j)) if frames else None
    e = dist(i, best) if frames else 9e9
    big = areaB.get(i, 0) > .5 or areaM.get(i, 0) > 2.0
    tol = 120 if big else 1e9 if size[i] < 1.2 else 500
    if e > tol and len(frames) < LIMIT: frames.append(i); parent[i] = i
    else: parent[i] = best
print(len(ids), 'ids ->', len(frames), 'frames'); print([int(i) for i in frames])
print('worst merges', sorted([(int(dist(i, parent[i])), int(i), int(parent[i]), round(float(areaB.get(i, 0)), 1), round(float(areaM.get(i, 0)), 1)) for i in ids if size[i] > .8], reverse=True)[:25])
print('301 group', [int(i) for i in ids if parent[i] == 301])
ix = {i: frames.index(parent[i]) for i in ids}
look = np.full(max(ids)+2, 255, np.uint8)
for i, v in ix.items(): look[i] = v
B = look[np.where(blocks < 0, max(ids)+1, blocks)]
tiny = {i for i in areaM if areaM[i] < 1.2 and i not in frames}
MO = []
for t in mos:
    m = np.where(np.isin(mos[t], list(tiny)), 255, look[mos[t]]).astype(np.uint8)
    MO.append(fill(m, 255))
f = h5py.File(SRC + 'Cao2024_SEAFLOOR_AGE_grid_0.00Ma.nc'); z = f['z'][:]
if f['lat'][0] < 0: z = z[::-1]
ii = ((yy+.5)/H*(z.shape[0]-1)).round().astype(int); jj = ((xx+.5)/W*(z.shape[1]-1)).round().astype(int)
age = z[ii, jj]; age = np.where(np.isfinite(age), np.clip(age, 0, 254), 255).astype(np.uint8)
QQ = np.array([[quat(i, t) for t in range(TMAX+1)] for i in frames], '<f4')
for k in range(1, TMAX+1):
    s = np.sign((QQ[:, k]*QQ[:, k-1]).sum(-1)); QQ[:, k] *= np.where(s == 0, 1, s)[:, None]
# The model has rotation jumps where an id is not in use. Continental frames must end exactly at
# the present day, so spread their jumps over time; ocean-only frames just skip them.
def qmul(a, b):
    x, y, z, w = np.moveaxis(a, -1, 0); X, Y, Z, V = np.moveaxis(b, -1, 0)
    return np.stack([w*X+x*V+y*Z-z*Y, w*Y-x*Z+y*V+z*X, w*Z+x*Y-y*X+z*V, w*V-x*X-y*Y-z*Z], -1)
def speed(q): return 2*np.arccos(np.clip(np.abs((q[1:]*q[:-1]).sum(-1)), 0, 1))*637.1
VMAX = 22.
for n, i in enumerate(frames):
    q = QQ[n].astype(float)
    if areaB.get(i, 0) > 0:
        for it in range(20000):
            sp = speed(q)
            if sp.max() <= VMAX: break
            k = np.where(sp > VMAX)[0]; m = np.zeros(len(q), bool)
            for o in range(-2, 4): m[np.clip(k+o, 0, len(q)-1)] = True
            m[0] = False; avg = q.copy(); avg[1:-1] = (q[:-2]+2*q[1:-1]+q[2:]); avg[-1] = q[-1]*.5+q[-2]*.5
            avg /= np.linalg.norm(avg, axis=1)[:, None]; q[m] = avg[m]
    else:
        sp = speed(q); o = q.copy()
        for k in range(1, len(q)):
            st = qmul(q[k], q[k-1]*[-1, -1, -1, 1]) if sp[k-1] <= VMAX else np.array([0, 0, 0, 1.])
            o[k] = qmul(st, o[k-1])
        q = o
    QQ[n] = q
print('max speed cm/yr', round(max(speed(q.astype(float)).max() for q in QQ), 1), 'frames', len(frames))
hd = json.dumps(dict(frames=[int(i) for i in frames], w=W, h=H, tmax=TMAX, dt=DT, slices=len(MO))).encode()
hd += b' '*((-len(hd)) % 4)
raw = struct.pack('<I', len(hd)) + hd + QQ.tobytes() + B.tobytes() + np.array(MO).tobytes() + age.tobytes()
out = os.path.join(os.path.dirname(__file__), '..', 'data', 'history.bin.gz')
gzip.open(out, 'wb', 9).write(raw); print(os.path.getsize(out))
rs = np.random.RandomState(5); pal = rs.randint(50, 255, (256, 3)).astype(np.uint8); pal[255] = 0
Image.fromarray(np.vstack([pal[B], np.repeat(np.repeat(age[..., None], 3, 2), 1, 1)]+[pal[MO[k//DT]] for k in (0, 60, 150, 250)])).resize((768, 2304)).save(cache+'/hist.png')

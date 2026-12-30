"""Builds data/earth-*.{bin.gz,webp}: present-day Earth on compact grids.

Elevation: AWS/Mapzen "terrarium" terrain tiles (ETOPO1, SRTM, GMTED...).
Plates:    PB2002 (Bird 2003) via github.com/fraxen/tectonicplates (ODC-BY).
Usage: python3 tools/build-earth.py <cache-dir>
"""
import sys, os, json, gzip, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image, ImageDraw

cache = sys.argv[1]; out = os.path.join(os.path.dirname(__file__), '..', 'data')
os.makedirs(cache, exist_ok=True); os.makedirs(out, exist_ok=True)
Z = 4; NT = 1 << Z

def tile(xy):
    x, y = xy; p = f'{cache}/t{Z}_{x}_{y}.png'
    if not os.path.exists(p):
        urllib.request.urlretrieve(f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{Z}/{x}/{y}.png', p)
    a = np.asarray(Image.open(p).convert('RGB')).astype(np.float32)
    return x, y, a[..., 0]*256 + a[..., 1] + a[..., 2]/256 - 32768

M = np.zeros((NT*256, NT*256), np.float32)
with ThreadPoolExecutor(8) as ex:
    for x, y, a in ex.map(tile, [(x, y) for x in range(NT) for y in range(NT)]):
        M[y*256:y*256+256, x*256:x*256+256] = a

W, H = 4096, 2048
lat = (0.5 - (np.arange(H)+.5)/H)*np.pi
my = (1 - np.arcsinh(np.tan(np.clip(lat, -1.4844, 1.4844)))/np.pi)/2*M.shape[0] - .5
y0 = np.clip(np.floor(my).astype(int), 0, M.shape[0]-2); fy = np.clip(my-y0, 0, 1)[:, None]
E = M[y0]*(1-fy) + M[y0+1]*fy
# beyond the Mercator limit: blend each pole to its last valid row's mean
for rows, sgn in ((np.where(lat > 1.483)[0], 1), (np.where(lat < -1.483)[0], -1)):
    edge = E[rows[-1]+1] if sgn > 0 else E[rows[0]-1]
    target = -3900. if sgn > 0 else 2800.
    for r in rows:
        t = min(1, (abs(lat[r])-1.483)/0.05)
        E[r] = edge*(1-t) + target*t

def blur_sphere(a, sig_km):
    """gaussian blur with constant ground sigma on an equirect grid"""
    sy = sig_km/(np.pi*6371/H); k = np.arange(-int(3*sy)-1, int(3*sy)+2); w = np.exp(-k*k/2/sy/sy); w /= w.sum()
    p = np.pad(a, ((len(k), len(k)), (0, 0)), 'edge'); b = sum(wi*p[len(k)+ki:len(k)+ki+H] for wi, ki in zip(w, k))
    f = np.fft.rfft(b, axis=1); m = np.arange(f.shape[1])[None]
    sr = sig_km/(6371*np.maximum(np.cos(lat), .01))[:, None]
    return np.fft.irfft(f*np.exp(-(m*sr)**2/2), W, axis=1).astype(np.float32)

lo = E.reshape(512, 4, 1024, 4).mean((1, 3))
gzip.open(f'{out}/earth-elev.bin.gz', 'wb', 9).write(np.round(lo).astype('<i2').tobytes())
R = E - blur_sphere(E, 25.)
enc = np.clip(128 + 127*np.sign(R)*np.sqrt(np.minimum(np.abs(R), 4000)/4000), 0, 255).astype(np.uint8)
Image.fromarray(enc).convert('RGB').save(f'{out}/earth-detail.webp', quality=82, method=6)

# plates ---------------------------------------------------------------
NAMES = ['AF', 'SO', 'AN', 'AR', 'AU', 'CA', 'CO', 'EU', 'IN', 'JF', 'NA', 'NZ', 'PA', 'PS', 'SA', 'SC', 'SU']
MERGE = dict(TI='SU', KE='AU', TO='AU', NI='AU', WL='AU', MO='AU', SB='PA', SS='PA', NB='PA', NH='AU', OK='NA', AP='SA', ND='SA',
  ON='EU', AM='EU', CL='PA', MA='PS', FT='PA', SL='AN', AS='EU', AT='EU', YA='EU', BU='SU', RI='CO', BH='AU', MS='SU', BS='SU',
  MN='PA', CR='AU', BR='PA', EA='NZ', JZ='NZ', GP='NZ', SW='SC', PM='CA')
im = Image.new('L', (W//2, H//2), 0); d = ImageDraw.Draw(im)
for f in json.load(open(f'{cache}/pb.json'))['features']:
    c = f['properties']['Code']; pid = NAMES.index(MERGE.get(c, c)) + 1
    g = f['geometry']; polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
    for p in polys:
        d.polygon([((x+180)/360*im.width, (90-y)/180*im.height) for x, y, *_ in p[0]], fill=pid)
P = np.asarray(im).copy()
while (P == 0).any():
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        q = np.roll(P, dx, 1) if dx else np.vstack([P[:1], P[:-1]]) if dy > 0 else np.vstack([P[1:], P[-1:]])
        P = np.where(P == 0, q, P)
P = P[::2, ::2] - 1
gzip.open(f'{out}/earth-plates.bin.gz', 'wb', 9).write(P.astype(np.uint8).tobytes())
print(E.min(), E.max(), (E > 0).mean(), {n: int((P == i).sum()) for i, n in enumerate(NAMES)})
pal = np.random.RandomState(3).randint(60, 255, (17, 3)); s = np.clip((lo+5000)/8000, .2, 1)[..., None]
Image.fromarray((pal[P]*s).astype(np.uint8)).save(f'{cache}/prev.png')

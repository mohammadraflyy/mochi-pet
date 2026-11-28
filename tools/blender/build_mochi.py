# Bangun semua karakter Mochi di Blender lalu ekspor ke glTF (.glb), plus .blend untuk diedit manual.
#
#   blender -b --factory-startup -P tools/blender/build_mochi.py -- <dir_glb> <dir_blend> [karakter ...]
#
# Koordinat Blender: Z ke atas, karakter menghadap -Y. Ekspor glTF (Y-up) memetakan (x, y, z) -> (x, z, -y).
# Setiap karakter memenuhi "kontrak" yang sama untuk ui/main.js:
#   Body (skinned, shape key CheekPuff), Belly, Rig (root -> body -> head), EyeOpen_L/R, EyeClosed_L/R,
#   EyeHappy_L/R, Brow_L/R, MouthOpen, Nose, Cheek_L/R, Paw (templat kaki), opsional Ear_L/R dan Tail.
# Nama objek pakai underscore karena GLTFLoader menghapus titik dari nama node.
import bpy
import bmesh
import math
import os
import random
import sys
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT_DIR = argv[0] if argv else "."
BLEND_DIR = argv[1] if len(argv) > 1 else None
ONLY = set(argv[2:])

# Warna pratinjau di Blender. Three.js mengganti material berdasarkan NAMA; warna diatur per skin di sana.
PREVIEW = {
    "fur": 0xF2A83C, "belly": 0xFFF6EA, "ear": 0xF2A83C, "earIn": 0xF6B3A6, "eye": 0x22180F,
    "shine": 0xFFFFFF, "nose": 0xE9767A, "cheek": 0xFF9D8F, "pad": 0xF6B3A6, "limb": 0xF2A83C,
    "brow": 0x9A5A1E, "mouthIn": 0x7A2E2E, "tooth": 0xFFFFFF, "spot": 0x7A4A2A, "gill": 0xE8608A,
    "hair": 0x3B2A20, "shoe": 0x3A3F4A, "pants": 0x4A5A78,
}


# ---------- Helper umum ----------
def _lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    global COL, MAT
    COL = bpy.context.scene.collection
    MAT = {}
    for name, hexcol in PREVIEW.items():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        rgb = [_lin(((hexcol >> s) & 255) / 255) for s in (16, 8, 0)]
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        bsdf.inputs["Base Color"].default_value = (*rgb, 1)
        bsdf.inputs["Roughness"].default_value = 0.7
        m.diffuse_color = (*rgb, 1)
        MAT[name] = m


def to_object(name, bm, mat, parent=None, smooth=True):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = smooth
    me.materials.append(MAT[mat])
    ob = bpy.data.objects.new(name, me)
    COL.objects.link(ob)
    if parent is not None:
        ob.parent = parent
    return ob


def ellipsoid(rx, ry, rz, seg=32, rings=20, offset=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * rx + offset[0], v.co.y * ry + offset[1], v.co.z * rz + offset[2]))
    return bm


def rounded_box(sx, sy, sz):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.bevel(bm, geom=list(bm.verts) + list(bm.edges), offset=0.18, segments=3, affect="EDGES")
    for v in bm.verts:
        v.co = Vector((v.co.x * sx, v.co.y * sy, v.co.z * sz))
    return bm


def tube(points, r, ring=10, caps=True):
    """Tabung sepanjang polyline. r boleh angka atau fungsi r(t) untuk tabung meruncing (t = 0..1)."""
    rad = r if callable(r) else (lambda _t: r)
    bm = bmesh.new()
    rings = []
    n = len(points)
    for i, p in enumerate(points):
        t = (points[min(i + 1, n - 1)] - points[max(i - 1, 0)]).normalized()
        ref = Vector((0, -1, 0)) if abs(t.dot(Vector((0, -1, 0)))) < 0.9 else Vector((0, 0, 1))
        a = t.cross(ref).normalized()
        b = t.cross(a).normalized()
        rr = rad(i / (n - 1))
        rings.append([bm.verts.new(p + rr * (math.cos(k / ring * 2 * math.pi) * a + math.sin(k / ring * 2 * math.pi) * b)) for k in range(ring)])
    for r0, r1 in zip(rings, rings[1:]):
        for k in range(ring):
            bm.faces.new((r0[k], r0[(k + 1) % ring], r1[(k + 1) % ring], r1[k]))
    if caps:
        for end, tt in ((points[0], 0.0), (points[-1], 1.0)):
            bmesh.ops.create_uvsphere(bm, u_segments=ring, v_segments=6, radius=rad(tt), matrix=Matrix.Translation(end))
    return bm


def smooth_path(pts, per=6):
    """Kurva Catmull-Rom melalui titik-titik kontrol, supaya tabung (ekor) melengkung mulus, tidak patah-patah."""
    out = []
    n = len(pts)
    for i in range(n - 1):
        p0, p1, p2, p3 = pts[max(i - 1, 0)], pts[i], pts[i + 1], pts[min(i + 2, n - 1)]
        for j in range(per):
            t = j / per
            t2, t3 = t * t, t * t * t
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(pts[-1])
    return out


def arc(radius, r, up=True, seg=18):
    """Busur setengah lingkaran di bidang XZ (menghadap -Y). up=True: bentuk ∩, False: bentuk ∪."""
    s = 1 if up else -1
    pts = [Vector((radius * math.cos(math.pi * i / seg), 0, s * radius * math.sin(math.pi * i / seg))) for i in range(seg + 1)]
    return tube(pts, r)


def place_on(ob, loc, nor, sink=0.0):
    """Tempel objek di permukaan: sumbu -Y lokal menghadap keluar mengikuti normal."""
    ob.location = loc - nor * sink
    ob.rotation_mode = "QUATERNION"
    ob.rotation_quaternion = nor.to_track_quat("-Y", "Z")


def smoothstep(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def V(x, y, z):
    return Vector((x, y, z)).normalized()


# ---------- Spesifikasi karakter ----------
# blobs: (pusat, radius xyz, ikut CheekPuff?) — elipsoid yang disatukan mulus (smooth union, kehalusan k).
# Permukaan diproyeksikan ke bola UV dari titik "core", jadi topologi tetap rapi & shape key mudah.
# shell(p): > 0 di area warna perut/muka (p = posisi di permukaan, koordinat Blender).
def ell(p, c, rx, rz):
    return 1 - ((p.x - c[0]) / rx) ** 2 - ((p.z - c[1]) / rz) ** 2


SPECS = {
    # Ref: hamster tegak seperti buah pir, kepala menyatu dengan badan, pipi tembem,
    # muka bawah & perut putih, telinga bulat, dua kaki kecil.
    "hamster": dict(
        core=(0, 0, 1.2), k=0.35, dz=0.25,
        blobs=[
            ((0, 0.0, 0.92), (1.06, 0.95, 0.84), False),  # badan
            ((0, -0.04, 1.72), (0.9, 0.8, 0.7), False),  # kepala
            ((-0.5, -0.42, 1.5), (0.38, 0.3, 0.28), True),  # pipi
            ((0.5, -0.42, 1.5), (0.38, 0.3, 0.28), True),
            ((0, -0.6, 1.54), (0.3, 0.24, 0.22), False),  # moncong
        ],
        shell=lambda p: min(-0.25 - p.y, max(ell(p, (0, 0.88), 0.8, 0.82), ell(p, (0, 1.5), 0.62, 0.22))),
        muzzle=False, teeth=False, whiskers=True, tufts=True,
        eyes=dict(x=0.4, z=1.8, rx=0.14, rz=0.16), ears="round", ear_pos=(0.6, 0.12, 2.18),
        nose="pink", nose_z=1.62, mouth=("omega", 1.52), paw="beans", feet="small",
    ),
    # Ref (screenshot model pengguna, 8 sudut): kadal kartun tegak seperti kaus kaki. Leher berbentuk tabung hampir
    # selebar kepala; kepala pipih dengan moncong lebar & tumpul yang maju, dua lubang hidung di ujung atas moncong,
    # senyum lebar melengkung naik di ujung. Dua bola mata besar di sisi kiri-kanan atas kepala, duduk di kelopak hijau.
    # Dari samping siluetnya huruf S: perut bawah menonjol ke depan, leher condong ke belakang, moncong maju.
    # Perut terang dari dada ke bawah. Lengan kurus dari dada atas, kaki pendek menekuk, ekor tebal panjang melingkar.
    "lizard": dict(
        core=(0, 0.02, 1.25), k=0.3, dz=0.5,
        blobs=[
            ((0, -0.06, 0.66), (0.5, 0.46, 0.62), False),  # perut bawah (lebar, menonjol ke depan)
            ((0, 0.02, 1.26), (0.38, 0.35, 0.5), False),  # dada
            ((0, 0.1, 1.76), (0.31, 0.3, 0.4), False),  # leher tabung (condong ke belakang)
        ],
        # Kepala = mesh sendiri (titik pusat sendiri) karena moncong menjorok jauh ke depan di atas leher:
        # permukaan tunggal yang diproyeksikan dari pusat badan tidak bisa membentuk dagu yang cekung.
        head_core=(0, -0.2, 2.1), head_k=0.2,
        head_blobs=[
            ((0, 0.06, 2.02), (0.3, 0.29, 0.22), False),  # pangkal kepala, menyatu ke leher
            ((0, -0.16, 2.13), (0.36, 0.44, 0.19), False),  # kepala pipih, memanjang ke depan, atas rata
            ((0, -0.55, 2.08), (0.32, 0.24, 0.14), False),  # moncong lebar & tumpul seperti paruh bebek
        ],
        shell=lambda p: min(-0.16 - p.y, ell(p, (0, 1.0), 0.34, 0.92)),
        muzzle=False, teeth=False, whiskers=False, cheeks=False,
        eyes=dict(ball=0.21, x=0.19, top_y=0.02, facing=(0.1, -1, 0.18), out=0.85, iris=0.36, lid=True),
        ears=None, nose="dots", nose_z=2.18, mouth=("smile", 2.04, 0.34, 0.045, 0.06), mouth_open_depth=0.1,
        paw="toes", feet="toes", feet_x=0.62, legs="bent", hip_x=0.3, tail="lizard",
    ),
    # Kelinci generik: kepala bulat di atas badan bulat, pipi tembem, telinga panjang, gigi depan, kaki panjang.
    "bunny": dict(
        core=(0, 0, 1.2), k=0.32, dz=0.25,
        blobs=[
            ((0, 0.0, 0.85), (0.98, 0.9, 0.76), False),
            ((0, -0.06, 1.72), (0.86, 0.78, 0.7), False),
            ((-0.45, -0.42, 1.5), (0.36, 0.3, 0.27), True),
            ((0.45, -0.42, 1.5), (0.36, 0.3, 0.27), True),
            ((0, -0.58, 1.55), (0.26, 0.22, 0.2), False),
        ],
        shell=lambda p: min(-0.25 - p.y, max(ell(p, (0, 0.85), 0.72, 0.7), ell(p, (0, 1.5), 0.55, 0.2))),
        muzzle=False, teeth=True, whiskers=True, tufts=False,
        eyes=dict(x=0.4, z=1.8, rx=0.13, rz=0.15), ears="long", ear_pos=(0.32, 0.0, 2.2),
        nose="pink", nose_z=1.62, mouth=("omega", 1.52), paw="beans", feet="long",
    ),
    # Kucing kartun: kepala bulat besar & sedikit melebar, pipi tembem, telinga segitiga, moncong kecil dengan
    # mulut ω, kumis, badan seperti buah pir, kaki bertapak "beans", ekor panjang yang melengkung naik.
    "cat": dict(
        core=(0, 0, 1.2), k=0.33, dz=0.25,
        blobs=[
            ((0, 0.04, 0.86), (0.9, 0.84, 0.8), False),  # badan
            ((0, -0.04, 1.74), (0.92, 0.8, 0.68), False),  # kepala (lebar)
            ((-0.42, -0.44, 1.5), (0.34, 0.28, 0.25), True),  # pipi
            ((0.42, -0.44, 1.5), (0.34, 0.28, 0.25), True),
            ((0, -0.6, 1.54), (0.26, 0.2, 0.19), False),  # moncong
        ],
        shell=lambda p: min(-0.3 - p.y, max(ell(p, (0, 0.86), 0.6, 0.72), ell(p, (0, 1.5), 0.56, 0.21))),
        muzzle=False, teeth=False, whiskers=True, tufts=False,
        eyes=dict(x=0.38, z=1.8, rx=0.15, rz=0.18), ears="cat", ear_pos=(0.5, 0.02, 2.1),
        nose="pink", nose_z=1.62, mouth=("omega", 1.52), paw="beans", feet="small", tail="cat",
    ),
    # Monyet chibi (orisinal): kepala bulat besar, wajah terang berbentuk hati (dua lingkar mata + moncong) dan
    # perut terang, telinga bulat lebar di samping kepala setinggi mata, moncong maju, tangan berjari, ekor panjang
    # melengkung dengan ujung melingkar.
    "monkey": dict(
        core=(0, 0, 1.2), k=0.33, dz=0.25,
        blobs=[
            ((0, 0.04, 0.86), (0.86, 0.8, 0.8), False),  # badan
            ((0, -0.02, 1.76), (0.88, 0.8, 0.72), False),  # kepala
            ((-0.36, -0.42, 1.5), (0.3, 0.26, 0.24), True),  # pipi
            ((0.36, -0.42, 1.5), (0.3, 0.26, 0.24), True),
            ((0, -0.66, 1.5), (0.42, 0.26, 0.26), False),  # moncong maju
        ],
        shell=lambda p: min(-0.22 - p.y, max(ell(p, (-0.3, 1.84), 0.36, 0.33), ell(p, (0.3, 1.84), 0.36, 0.33),
                                             ell(p, (0, 1.5), 0.56, 0.3), ell(p, (0, 0.86), 0.6, 0.66))),
        muzzle=False, teeth=False, whiskers=False, tufts=True,
        eyes=dict(x=0.3, z=1.82, rx=0.13, rz=0.16), ears="monkey", ear_pos=(0.86, 0.02, 1.8),
        nose="dots", nose_z=1.64, mouth=("smile", 1.48, 0.16, 0.05, 0.02), paw="hand", paw_mat="pad", feet="small",
        tail="monkey",
    ),
    # Manusia chibi (orisinal): kepala besar bulat di atas leher pendek, bahu jelas (tempat tali vest), badan
    # kecil memakai kemeja, celana, sepatu. Telinga manusia di samping kepala setinggi mata (tempat headset helm),
    # rambut = lapisan tebal di atas tempurung dengan poni bergelombang + jambul kecil (ahoge).
    "human": dict(
        core=(0, 0.02, 0.8), k=0.2, dz=0.18,
        blobs=[
            ((0, 0.02, 0.74), (0.5, 0.38, 0.46), False),  # badan
            ((0, 0.03, 1.04), (0.62, 0.36, 0.2), False),  # bahu
            ((0, 0.05, 1.3), (0.16, 0.15, 0.22), False),  # leher
        ],
        head_core=(0, 0.0, 1.95), head_k=0.18,
        head_blobs=[
            ((0, 0.02, 1.98), (0.7, 0.64, 0.64), False),  # tempurung
            ((0, -0.12, 1.7), (0.5, 0.46, 0.38), False),  # pipi & dagu bulat
            ((-0.3, -0.36, 1.68), (0.2, 0.16, 0.15), True),  # pipi (mengembung)
            ((0.3, -0.36, 1.68), (0.2, 0.16, 0.15), True),
        ],
        head_band=(1.12, 1.32),  # badan tetap ikut tulang badan, kepala mulai dari leher
        # kemeja: badan di atas pinggang sampai pangkal leher; celana: di bawah pinggang
        shell=lambda p: min(1.2 - p.z, p.z - 0.42),
        shells=[("Pants", "pants", lambda p: 0.46 - p.z, 0.009)],
        hair=dict(front=2.16, side=1.99, back=1.5, off=0.055, bangs=0.07),
        muzzle=False, teeth=False, whiskers=False, tufts=False,
        eyes=dict(x=0.25, z=1.84, rx=0.11, rz=0.15), ears="human", ear_pos=(0.66, 0.06, 1.8),
        nose="dots", nose_z=1.72, mouth=("smile", 1.6, 0.12, 0.04, 0.02), mouth_open_depth=0.12,
        paw="hand", paw_mat="pad", feet="shoes", legs="pants", hip_x=0.22, feet_x=0.24,
    ),
    # Ref: kepala besar & lebar, badan kecil di bawahnya, mata besar, insang berbulu, kaki kecil, ekor bersirip.
    "axolotl": dict(
        core=(0, 0, 1.1), k=0.3, dz=-0.05,
        blobs=[
            ((0, -0.05, 1.45), (1.12, 0.82, 0.66), False),  # kepala
            ((0, 0.1, 0.62), (0.62, 0.58, 0.5), False),  # badan
            ((-0.62, -0.42, 1.25), (0.34, 0.28, 0.26), True),
            ((0.62, -0.42, 1.25), (0.34, 0.28, 0.26), True),
        ],
        shell=lambda p: min(-0.15 - p.y, ell(p, (0, 0.62), 0.48, 0.42)),
        muzzle=False, teeth=False, whiskers=False,
        eyes=dict(ball=0.2, x=0.52, z=1.55, facing=(0.12, -1, 0.05), out=0.45, iris=0.66),
        ears="gills", ear_pos=(1.06, 0.15, 1.6),
        nose="dots", nose_z=1.4, mouth=("smile", 1.3, 0.3), paw="fingers", feet="fingers", feet_x=0.42, legs="dangle", tail="axolotl",
    ),
}


# Manusia perempuan: badan & pakaian sama, rambut panjang sampai bahu + untaian di sisi wajah, poni tanpa jambul,
# bulu mata di sudut luar mata.
SPECS["human_f"] = dict(
    SPECS["human"],
    hair=dict(front=2.18, side=1.86, back=1.3, off=0.06, bangs=0.05, ahoge=False),
    lashes=True,
)


def shell(name, mat, keep, units, body, off=0.007):
    """Salin bagian badan tempat keep(u) > 0 (u = arah di bola satuan), sedikit diangkat sepanjang normal.
    Tepinya dihaluskan: titik di luar digeser ke garis keep(u) = 0 sehingga batas warna mulus, tidak bergerigi.
    Shape key ikut tersalin sehingga lapisan ini ikut mengembung bersama pipi."""
    me = body.data.copy()
    me.name = name
    me.materials.clear()
    me.materials.append(MAT[mat])
    ob = bpy.data.objects.new(name, me)
    COL.objects.link(ob)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    bm.normal_update()
    layers = list(bm.verts.layers.shape.values())
    val = [keep(v.co) for v in bm.verts]  # dinilai pada posisi permukaan asli
    for v in bm.verts:
        n = v.normal.copy()
        v.co += n * off
        for lay in layers:
            v[lay] = v[lay] + n * off
    dead = [f for f in bm.faces if not any(val[v.index] > 0 for v in f.verts)]
    # Titik luar yang masih dipakai: geser ke perpotongan nol di sepanjang rusuk menuju titik dalam
    moves = {}
    for v in bm.verts:
        if val[v.index] > 0:
            continue
        targets = []
        for e in v.link_edges:
            w = e.other_vert(v)
            if val[w.index] > 0:
                t = val[w.index] / (val[w.index] - val[v.index])  # 0 = di w, 1 = di v
                targets.append((w, t))
        if targets:
            moves[v] = targets
    for v, targets in moves.items():
        co = Vector()
        lay_co = {lay: Vector() for lay in layers}
        for w, t in targets:
            co += w.co.lerp(v.co, t)
            for lay in layers:
                lay_co[lay] += w[lay].lerp(v[lay], t)
        v.co = co / len(targets)
        for lay in layers:
            v[lay] = lay_co[lay] / len(targets)
    bmesh.ops.delete(bm, geom=dead, context="FACES_ONLY")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bm.to_mesh(me)
    bm.free()
    return ob


# ---------- Pembangun karakter ----------
def build(cid, spec):
    reset_scene()
    dz = spec.get("dz", 0.0)  # pangkal tulang kepala = 1.15 + dz
    core = Vector(spec["core"])
    k = spec["k"]

    def sdf(p, puff, blobs=None, k=k):
        d = None
        for c, r, puffy in (blobs or spec["blobs"]):
            sc = 1.0 + (0.3 * (puff - 1) if puffy else 0.0)
            rr = (r[0] * sc, r[1] * sc, r[2] * sc)
            q = Vector(((p.x - c[0]) / rr[0], (p.y - c[1]) / rr[1], (p.z - c[2]) / rr[2]))
            di = (q.length - 1) * min(rr)
            if d is None:
                d = di
            else:  # smooth minimum: sambungan antar blob melengkung halus
                h = max(k - abs(d - di), 0.0) / k
                d = min(d, di) - h * h * k * 0.25
        return d

    def surface(u, puff=1.0, blobs=None, core=core, k=k):
        """Titik permukaan terluar sepanjang arah u dari core (marching dari luar ke dalam + bisection)."""
        t = 3.6
        while t > 0 and sdf(core + u * t, puff, blobs, k) > 0:
            t -= 0.03
        lo, hi = max(t, 0.0), t + 0.03
        for _ in range(18):
            mid = (lo + hi) / 2
            if sdf(core + u * mid, puff, blobs, k) > 0:
                hi = mid
            else:
                lo = mid
        p = core + u * ((lo + hi) / 2)
        floor = 0.14
        if p.z < floor:  # dasar duduk rata
            p.z = floor + (p.z - floor) * 0.2
        return p

    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=96, v_segments=72, radius=1.0)
    units = [v.co.normalized() for v in bm.verts]
    for v, u in zip(bm.verts, units):
        v.co = surface(u)
    body = to_object("Body", bm, "fur")
    body.shape_key_add(name="Basis")
    puff_key = body.shape_key_add(name="CheekPuff", from_mix=False)
    for i, u in enumerate(units):
        puff_key.data[i].co = surface(u, puff=1.9)

    bvh = BVHTree.FromObject(body, bpy.context.evaluated_depsgraph_get())
    face_bvhs = [bvh]  # permukaan untuk menempel fitur wajah (badan + moncong)
    if spec.get("head_blobs"):
        hb = bmesh.new()
        bmesh.ops.create_uvsphere(hb, u_segments=72, v_segments=48, radius=1.0)
        hcore = Vector(spec["head_core"])
        for v in hb.verts:
            v.co = surface(v.co.normalized(), 1.0, spec["head_blobs"], hcore, spec.get("head_k", k))
        head_mesh = to_object("Head", hb, "fur")
        bpy.context.view_layer.update()
        head_bvh = BVHTree.FromObject(head_mesh, bpy.context.evaluated_depsgraph_get())
        face_bvhs.insert(0, head_bvh)
    else:
        head_bvh = None

    def top_hit(x, y):
        """Titik tertinggi permukaan (badan/kepala) di (x, y), untuk menaruh mata di atas kepala."""
        best = None
        for b in face_bvhs:
            loc, nor, _, dist = b.ray_cast(Vector((x, y, 10)), Vector((0, 0, -1)))
            if loc is not None and (best is None or dist < best[2]):
                best = (loc, nor, dist)
        return best[0], best[1]

    def front_hit(x, z):
        best = None
        for b in face_bvhs:
            loc, nor, _, dist = b.ray_cast(Vector((x, -5, z)), Vector((0, 1, 0)))
            if loc is not None and (best is None or dist < best[2]):
                best = (loc, nor, dist)
        return best[0], best[1]

    def surface_curve(xz, r, lift=0.0):
        pts = []
        for x, z in xz:
            loc, nor = front_hit(x, z)
            pts.append(loc + nor * lift)
        return tube(pts, r, 8)

    # Perut / pola warna. "shell" = lapisan tipis yang menempel di permukaan badan (ikut shape key CheekPuff),
    # dipakai untuk pola bulu dua warna yang bersambung (moncong-pipi-perut).
    extra_shells = []
    for nm, mt, kp, off in spec.get("shells", []):
        extra_shells.append(shell(nm, mt, kp, units, body, off=off))
    if spec.get("shell"):
        belly = shell("Belly", "belly", spec["shell"], units, body)
    else:
        bx, by, bz, bh = spec["belly"]
        loc, _ = front_hit(0, bh)
        belly = to_object("Belly", ellipsoid(bx, by, bz, 48, 32), "belly")
        belly.location = loc + Vector((0, by * 0.8, 0))

    # Moncong putih (hamster, kelinci): menutup moncong & dagu
    if spec["muzzle"]:
        loc, nor = front_hit(0, spec["nose_z"] - 0.1)
        muzzle = to_object("Muzzle", ellipsoid(0.3, 0.19, 0.2, 32, 20), "belly")
        place_on(muzzle, loc, nor, sink=0.15)
        # Bakukan transform agar BVH-nya berada di koordinat dunia, lalu ikutkan saat menempel hidung/mulut
        bpy.context.view_layer.update()
        muzzle.data.transform(muzzle.matrix_basis)
        muzzle.matrix_basis = Matrix.Identity(4)
        face_bvhs.append(BVHTree.FromObject(muzzle, bpy.context.evaluated_depsgraph_get()))

    # ---------- Rambut (manusia): salinan tempurung kepala di atas garis rambut, diangkat tebal ----------
    if spec.get("hair") and spec.get("head_blobs"):
        hs = spec["hair"]

        def hairline(p):
            t = smoothstep(-0.55, 0.45, p.y)  # 0 = depan, 1 = belakang
            side = min(1.0, abs(p.x) / 0.6)
            line = hs["front"] + (hs["side"] - hs["front"]) * side * (1 - t) + (hs["back"] - hs["front"]) * t
            if p.y < 0:  # poni bergelombang di dahi
                line -= hs["bangs"] * abs(math.sin(p.x * 11.0)) * (1 - side)
            return p.z - line
        hair = shell("Hair", "hair", hairline, None, head_mesh, off=hs["off"])
        # Gaya rambut tambahan, semua ada di model; UI menampilkan satu gaya (nama HairX_<gaya>_*).
        # panjang: tirai di belakang kepala sampai bahu + untaian tebal membingkai wajah
        bm_h = bmesh.new()
        bmesh.ops.create_uvsphere(bm_h, u_segments=56, v_segments=36, radius=1.0)
        for v in bm_h.verts:
            v.co = Vector((v.co.x * 0.76, v.co.y * 0.66 + 0.1, v.co.z * 0.78 + 1.72))
        bmesh.ops.delete(bm_h, geom=[v for v in bm_h.verts if v.co.y < -0.12], context="VERTS")
        to_object("HairX_long_back", bm_h, "hair")
        to_object("HairX_long_end", ellipsoid(0.62, 0.3, 0.17, 40, 20), "hair").location = (0, 0.16, 1.04)
        for side in (-1, 1):
            pts = smooth_path([Vector((side * 0.62, -0.18, 2.02)), Vector((side * 0.7, -0.22, 1.74)),
                               Vector((side * 0.66, -0.2, 1.42)), Vector((side * 0.6, -0.12, 1.16))])
            lock = to_object(f"HairX_long_{'L' if side < 0 else 'R'}", tube(pts, lambda t: 0.15 - 0.05 * t, 14), "hair")
            for v in lock.data.vertices:  # pipihkan (helaian, bukan tali)
                v.co.y = -0.18 + (v.co.y + 0.18) * 0.55
        # kuncir kuda: ikat rambut di belakang kepala, ekor tebal melengkung turun
        to_object("HairX_ponytail_tie", ellipsoid(0.13, 0.08, 0.1, 20, 12), "pants").location = (0, 0.68, 2.06)
        pts = smooth_path([Vector((0, 0.7, 2.08)), Vector((0, 0.9, 1.92)), Vector((0, 0.92, 1.62)), Vector((0, 0.8, 1.34))])
        to_object("HairX_ponytail_tail", tube(pts, lambda t: 0.17 * (1 - t) ** 0.6 + 0.03, 16), "hair")
        # cepol: sanggul bulat di atas-belakang kepala
        to_object("HairX_bun_ball", ellipsoid(0.26, 0.24, 0.22, 32, 20), "hair").location = (0, 0.42, 2.58)
        to_object("HairX_bun_tie", ellipsoid(0.2, 0.18, 0.06, 24, 10), "pants").location = (0, 0.38, 2.42)
        # kuncir dua: dua ekor di sisi belakang kepala
        for side in (-1, 1):
            tag = "L" if side < 0 else "R"
            to_object(f"HairX_twin_tie{tag}", ellipsoid(0.08, 0.1, 0.1, 16, 10), "pants").location = (side * 0.6, 0.34, 2.2)
            pts = smooth_path([Vector((side * 0.64, 0.36, 2.2)), Vector((side * 0.88, 0.42, 2.04)),
                               Vector((side * 0.94, 0.4, 1.72)), Vector((side * 0.84, 0.32, 1.46))])
            to_object(f"HairX_twin_{tag}", tube(pts, lambda t: 0.13 * (1 - t) ** 0.6 + 0.03, 14), "hair")
        # jambul kecil di ubun-ubun
        top_loc, _ = top_hit(0.05, 0.05)
        for i, (x, rx_, ry_) in enumerate(((0.06, 0.5, 0.2), (-0.05, 0.3, -0.35)) if hs.get("ahoge", True) else ()):
            a = to_object(f"HairTuft_{i}", ellipsoid(0.05, 0.05, 0.17, 16, 10, offset=(0, 0, 0.14)), "hair")
            a.location = top_loc + Vector((x, 0, hs["off"] - 0.03))
            a.rotation_euler = (rx_, ry_, 0)

    # ---------- Telinga / insang ----------
    if spec["ears"] == "human":
        # Telinga manusia: setengah oval di samping kepala, sedikit condong ke belakang. Bukan Ear_* supaya tidak
        # ikut animasi kibas telinga hewan.
        for side, tag in ((-1, "L"), (1, "R")):
            ex, ey, ez = spec["ear_pos"]
            hit = head_bvh.ray_cast(Vector((side * 5, ey, ez)), Vector((-side, 0, 0)))[0]
            ear = to_object(f"HumanEar_{tag}", ellipsoid(0.07, 0.11, 0.15), "fur")
            ear.location = (hit.x + side * 0.03, ey + 0.02, ez) if hit else (side * ex, ey, ez)
            ear.rotation_euler = (0.1, 0, side * -0.15)
            inner = to_object(f"HumanEarIn_{tag}", ellipsoid(0.03, 0.06, 0.09, 16, 10), "earIn", parent=ear)
            inner.location = (side * 0.035, -0.02, 0)
    elif spec["ears"] == "monkey":
        # Telinga monyet: piringan bulat lebar menempel di sisi kepala setinggi mata, bagian dalam terang
        for side, tag in ((-1, "L"), (1, "R")):
            ex, ey, ez = spec["ear_pos"]
            hit = bvh.ray_cast(Vector((side * 5, ey, ez)), Vector((-side, 0, 0)))[0]
            ear = to_object(f"Ear_{tag}", ellipsoid(0.09, 0.24, 0.27), "ear")
            ear.location = (hit.x + side * 0.06, ey, ez) if hit else (side * ex, ey, ez)
            ear.rotation_euler = (0, 0, side * 0.35)
            inner = to_object(f"EarIn_{tag}", ellipsoid(0.04, 0.16, 0.18), "earIn", parent=ear)
            inner.location = (side * 0.06, -0.02, 0)
    elif spec["ears"] == "small":
        # Telinga hamster: kecil, tipis seperti mangkuk, di atas-belakang kepala, condong keluar
        for side, tag in ((-1, "L"), (1, "R")):
            ear = to_object(f"Ear_{tag}", ellipsoid(0.2, 0.07, 0.21, offset=(0, 0, 0.16)), "ear")
            for v in ear.data.vertices:
                if v.co.y < 0:
                    v.co.y *= 0.35
            ear.location = (side * 0.66, 0.3, 1.9)
            ear.rotation_euler = (-0.1, side * 0.5, side * -0.35)
            inner = to_object(f"EarIn_{tag}", ellipsoid(0.12, 0.03, 0.13), "earIn", parent=ear)
            inner.location = (0, -0.045, 0.17)
    elif spec["ears"] == "round":
        for side, tag in ((-1, "L"), (1, "R")):
            ear = to_object(f"Ear_{tag}", ellipsoid(0.27, 0.12, 0.26, offset=(0, 0, 0.2)), "ear")
            for v in ear.data.vertices:
                if v.co.y < 0:
                    v.co.y *= 0.5
            ex, ey, ez = spec["ear_pos"]
            ear.location = (side * ex, ey, ez)
            ear.rotation_euler = (0.1, side * 0.5, 0)
            inner = to_object(f"EarIn_{tag}", ellipsoid(0.15, 0.04, 0.15), "earIn", parent=ear)
            inner.location = (0, -0.06, 0.21)
    elif spec["ears"] == "cat":
        # Telinga segitiga: elipsoid yang makin ke atas makin sempit sampai runcing, condong keluar
        H = 0.5

        def pinch(ob):
            for v in ob.data.vertices:
                h = min(1.0, max(0.0, v.co.z / H))
                f = (1 - h) ** 0.85 + 0.06
                v.co.x *= f
                v.co.y *= f if v.co.y > 0 else f * 0.5
        for side, tag in ((-1, "L"), (1, "R")):
            ear = to_object(f"Ear_{tag}", ellipsoid(0.3, 0.13, H), "ear")
            for v in ear.data.vertices:
                v.co.z = max(v.co.z, -0.05)
            pinch(ear)
            ex, ey, ez = spec["ear_pos"]
            ear.location = (side * ex, ey, ez)
            ear.rotation_euler = (-0.05, side * 0.35, side * -0.32)
            inner = to_object(f"EarIn_{tag}", ellipsoid(0.19, 0.04, H * 0.78), "earIn", parent=ear)
            pinch(inner)
            inner.location = (0, -0.075, 0.03)
    elif spec["ears"] == "long":
        for side, tag in ((-1, "L"), (1, "R")):
            ear = to_object(f"Ear_{tag}", ellipsoid(0.17, 0.08, 0.56, offset=(0, 0, 0.5)), "ear")
            for v in ear.data.vertices:
                if v.co.y < 0:
                    v.co.y *= 0.4
            ex, ey, ez = spec["ear_pos"]
            ear.location = (side * ex, ey, ez)
            ear.rotation_euler = (-0.12, side * 0.28, 0)
            inner = to_object(f"EarIn_{tag}", ellipsoid(0.09, 0.03, 0.42), "earIn", parent=ear)
            inner.location = (0, -0.05, 0.52)
    elif spec["ears"] == "gills":
        # Insang berumbai: Ear_L/R = pangkal; batang & rumbai jadi anaknya sehingga ikut bergoyang
        for side, tag in ((-1, "L"), (1, "R")):
            base = to_object(f"Ear_{tag}", ellipsoid(0.12, 0.12, 0.12, 16, 10), "gill")
            ex, ey, ez = spec["ear_pos"]
            base.location = (side * ex, ey, ez)
            for k, ang in enumerate((58, 18, -22)):
                a = math.radians(ang)
                dirv = Vector((side * math.cos(a), 0.12, math.sin(a))).normalized()
                perp = Vector((-dirv.z, 0, dirv.x)).normalized()  # tegak lurus batang, di bidang depan
                pts = [dirv * (0.6 * i / 6) for i in range(7)]
                to_object(f"Gill_{tag}_{k}", tube(pts, lambda t: 0.06 - 0.025 * t, 8), "gill", parent=base)
                for j in range(1, 7):
                    c = dirv * (0.6 * (j + 0.3) / 7.3)
                    for s2 in (-1, 1):
                        tip = c + perp * s2 * 0.1
                        to_object(f"Frill_{tag}_{k}_{j}_{s2}", tube([c, tip], lambda t: 0.032 - 0.012 * t, 6), "gill", parent=base)

    # Jambul (hamster, kelinci)
    if spec.get("tufts"):
        top = bvh.ray_cast(Vector((0, -0.12, 10)), Vector((0, 0, -1)))[0].z - 0.02
        for i, (x, rot) in enumerate(((-0.08, -0.5), (0.07, 0.32))):
            t = to_object(f"Tuft_{i}", ellipsoid(0.06, 0.06, 0.15, 16, 10), "fur")
            t.location = (x, -0.12, top)
            t.rotation_euler = (0.15, rot, 0)

    # ---------- Mata, alis, pipi, kumis ----------
    e = spec["eyes"]
    if e.get("ball"):
        # Bola mata putih menonjol + pupil (Pupil_L/R). Mata tertutup digambar di depan bola mata.
        R = e["ball"]
        for side, tag in ((-1, "L"), (1, "R")):
            if e.get("top_y") is not None:  # duduk di atas kepala (kadal), bukan di muka
                loc, nor = top_hit(side * e["x"], e["top_y"])
            else:
                loc, nor = front_hit(side * e["x"], e["z"])
            fx, fy, fz = e["facing"]
            face = Vector((side * fx, fy, fz)).normalized()
            c = loc + nor * (R * (e["out"] - 0.5))
            eye = to_object(f"EyeOpen_{tag}", ellipsoid(R, R * 0.92, R * 1.05, 32, 20), "tooth")
            place_on(eye, c, face)
            if e.get("lid"):
                bm_lid = bmesh.new()
                bmesh.ops.create_uvsphere(bm_lid, u_segments=32, v_segments=20, radius=1.0)
                for v in bm_lid.verts:
                    v.co = Vector((v.co.x * R * 1.1, v.co.y * R * 1.04, v.co.z * R * 1.12))
                # buang bagian atas & depan-atas: kelopak hanya menutup separuh bawah bola mata
                bmesh.ops.delete(bm_lid, geom=[v for v in bm_lid.verts if v.co.z > -R * 0.42 - max(0.0, -v.co.y) * 0.12], context="VERTS")
                lid = to_object(f"EyeLid_{tag}", bm_lid, "fur")
                place_on(lid, c, face, sink=R * 0.02)
            ir = e.get("iris", 0.5)
            pupil = to_object(f"Pupil_{tag}", ellipsoid(R * ir, R * 0.28, R * ir * 1.1, 24, 14), "eye", parent=eye)
            pupil.location = (-side * R * 0.08, -R * 0.78, -R * 0.02)
            s1 = to_object(f"Shine_{tag}_1", ellipsoid(R * 0.15 * ir / 0.5, 0.02, R * 0.15 * ir / 0.5, 16, 10), "shine", parent=pupil)
            s1.location = (R * ir * 0.35, -R * 0.24, R * ir * 0.4)
            front = c + face * R * 0.93
            closed = to_object(f"EyeClosed_{tag}", arc(R * 0.62, 0.022, up=False), "eye")
            place_on(closed, front + Vector((0, 0, 0.02)), face, sink=-0.005)
            happy = to_object(f"EyeHappy_{tag}", arc(R * 0.62, 0.022, up=True), "eye")
            place_on(happy, front + Vector((0, 0, -0.05)), face, sink=-0.005)
            brow_pts = [Vector((0.17 * math.cos(a), 0, 0.17 * math.sin(a) - 0.16)) for a in (math.radians(d) for d in range(66, 115, 6))]
            brow = to_object(f"Brow_{tag}", tube(brow_pts, 0.02, 8), "brow")
            place_on(brow, c + face * R * 0.55 + Vector((0, 0, R * 1.12)), face)
            if spec.get("cheeks", True):
                cl, cn = front_hit(side * (e["x"] + 0.24), e["z"] - R - 0.2)
                cheek = to_object(f"Cheek_{tag}", ellipsoid(0.15, 0.05, 0.09, 24, 12), "cheek")
                place_on(cheek, cl, cn, sink=0.008)
    for side, tag in (() if e.get("ball") else ((-1, "L"), (1, "R"))):
        loc, nor = front_hit(side * e["x"], e["z"])
        eye = to_object(f"EyeOpen_{tag}", ellipsoid(e["rx"], 0.07, e["rz"]), "eye")
        place_on(eye, loc, nor, sink=0.025)
        if spec.get("lashes"):
            for i, (a, ln) in enumerate(((50, 0.07), (25, 0.08), (5, 0.06))):
                r_ = math.radians(a)
                base_ = Vector((side * e["rx"] * math.cos(r_), -0.02, e["rz"] * math.sin(r_)))
                d = Vector((side * math.cos(r_ - 0.5), 0, math.sin(r_ + 0.4))).normalized()
                to_object(f"Lash_{tag}_{i}", tube([base_, base_ + d * ln], lambda t: 0.016 * (1 - t) + 0.004, 6), "eye", parent=eye)
        s1 = to_object(f"Shine_{tag}_1", ellipsoid(e["rx"] * 0.36, 0.02, e["rx"] * 0.36, 16, 10), "shine", parent=eye)
        s1.location = (e["rx"] * 0.35, -0.07, e["rz"] * 0.38)
        s2 = to_object(f"Shine_{tag}_2", ellipsoid(e["rx"] * 0.17, 0.01, e["rx"] * 0.17, 12, 8), "shine", parent=eye)
        s2.location = (-e["rx"] * 0.3, -0.072, -e["rz"] * 0.35)

        ar = max(0.08, e["rx"] * 0.85)
        closed = to_object(f"EyeClosed_{tag}", arc(ar, 0.022, up=False), "eye")
        place_on(closed, loc + Vector((0, 0, 0.02)), nor, sink=-0.01)
        happy = to_object(f"EyeHappy_{tag}", arc(ar, 0.022, up=True), "eye")
        place_on(happy, loc + Vector((0, 0, -0.04)), nor, sink=-0.01)

        bl, bn = front_hit(side * e["x"], e["z"] + e["rz"] + 0.11)
        brow_pts = [Vector((0.2 * math.cos(a), 0, 0.2 * math.sin(a) - 0.19)) for a in (math.radians(d) for d in range(66, 115, 6))]
        brow = to_object(f"Brow_{tag}", tube(brow_pts, 0.022, 8), "brow")
        place_on(brow, bl, bn, sink=-0.012)

        cl, cn = front_hit(side * (e["x"] + 0.28), e["z"] - 0.3)
        cheek = to_object(f"Cheek_{tag}", ellipsoid(0.18, 0.05, 0.11, 24, 12), "cheek")
        place_on(cheek, cl, cn, sink=0.008)

        if spec["whiskers"]:
            for k, (dz_, ang) in enumerate(((0.05, 0.12), (-0.01, 0.0), (-0.07, -0.14))):
                wl, wn = front_hit(side * 0.3, spec["nose_z"] - 0.06 + dz_)
                start = wl + wn * 0.01
                end = start + Vector((side * 0.5, 0.14, ang))
                mid = (start + end) / 2 + Vector((0, -0.02, 0.02))
                to_object(f"Whisker_{tag}_{k}", tube([start, mid, end], 0.008, 6), "eye")

    # ---------- Hidung, mulut, gigi ----------
    if spec["nose"] == "pink":
        loc, nor = front_hit(0, spec["nose_z"])
        nose = to_object("Nose", ellipsoid(0.08, 0.05, 0.058, 24, 14), "nose")
        place_on(nose, loc, nor, sink=0.005)
    else:  # dua lubang hidung kecil
        bm = bmesh.new()
        for x in (-0.07, 0.07):
            bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=8, radius=0.022, matrix=Matrix.Translation((x, 0, 0)))
        loc, nor = front_hit(0, spec["nose_z"])
        nose = to_object("Nose", bm, "brow")
        place_on(nose, loc, nor, sink=0.008)

    kind, mz = spec["mouth"][0], spec["mouth"][1]
    if kind == "omega":
        for i, x in enumerate((-0.055, 0.055)):
            ml, mn = front_hit(x, mz)
            m = to_object(f"Mouth_{i}", arc(0.055, 0.016, up=False, seg=12), "eye")
            place_on(m, ml, mn, sink=-0.004)
        half, depth = 0.1, spec.get("mouth_open_depth", 0.16)
        top = lambda s_: mz + 0.012 - 0.012 * (1 - s_ * s_)
    else:  # senyum lebar yang mengikuti lengkung wajah
        half_line = spec["mouth"][2]
        drop = spec["mouth"][3] if len(spec["mouth"]) > 3 else 0.1  # seberapa dalam lengkung senyum
        curl = spec["mouth"][4] if len(spec["mouth"]) > 4 else 0.03  # ujung senyum naik
        xz = []
        for i in range(17):
            s_ = 2 * i / 16 - 1
            xz.append((half_line * s_, mz - drop * (1 - s_ * s_) + curl * s_ ** 6))
        to_object("Mouth_0", surface_curve(xz, 0.02, lift=0.006), "eye")
        half, depth = half_line * 0.86, spec.get("mouth_open_depth", 0.18)
        top = lambda s_: mz - drop * (1 - (s_ * 1.0) ** 2) + curl * s_ ** 6

    # Mulut terbuka: bentuk "D" yang menempel di permukaan wajah. Tepi atas = garis mulut tertutup,
    # bagian bawah membulat ke bawah. Shape key "Open": basis = hampir tertutup, kunci = terbuka penuh.
    # Tiga lapis: tepi gelap (MouthRim), rongga (MouthOpen), lidah (MouthTongue).
    def mouth_patch(name, mat, h, top_f, d_closed, d_open, lift, s_range=(-1.0, 1.0), v_range=(0.0, 1.0), cols=24, rows=7):
        def grid(d):
            pts = []
            for r in range(rows + 1):
                v = v_range[0] + (v_range[1] - v_range[0]) * r / rows
                for c in range(cols + 1):
                    s_ = s_range[0] + (s_range[1] - s_range[0]) * c / cols
                    t = top_f(s_)
                    zz = t - d * (max(0.0, 1 - s_ * s_) ** 0.6) * v
                    loc, nor = front_hit(h * s_, zz)
                    pts.append(loc + nor * lift)
            return pts
        base, opened = grid(d_closed), grid(d_open)
        bm = bmesh.new()
        vs = [bm.verts.new(p_) for p_ in base]
        for r in range(rows):
            for c in range(cols):
                i = r * (cols + 1) + c
                bm.faces.new((vs[i], vs[i + 1], vs[i + cols + 2], vs[i + cols + 1]))
        ob = to_object(name, bm, mat)
        ob.shape_key_add(name="Basis", from_mix=False)
        key = ob.shape_key_add(name="Open", from_mix=False)
        for i, p_ in enumerate(opened):
            key.data[i].co = p_
        return ob

    mouth_patch("MouthRim", "eye", half + 0.026, lambda s_: top(s_) + 0.02, 0.05, depth + 0.045, 0.004)
    mouth_patch("MouthOpen", "mouthIn", half, top, 0.01, depth, 0.007)
    mouth_patch("MouthTongue", "nose", half * 0.55, lambda s_: top(s_ * 0.55) - 0.0, 0.004, depth * 0.95, 0.010,
                v_range=(0.55, 1.0))

    if spec["teeth"]:
        for i, x in enumerate((-0.028, 0.028)):
            tl, tn = front_hit(x, mz - 0.075)
            tooth = to_object(f"Tooth_{i}", rounded_box(0.05, 0.03, 0.075), "tooth")
            place_on(tooth, tl, tn, sink=-0.006)  # di depan mulut terbuka

    # ---------- Bintik (gecko) ----------
    random.seed(7)
    for i in range(spec.get("spots", 0)):
        while True:
            u = Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(-1, 1)))
            if 0.2 < u.length <= 1:
                u.normalize()
                if u.y > -0.5 and u.z > -0.15:
                    break
        target = center + Vector((u.x * rx, u.y * ry, u.z * rz)) * 1.3
        loc, nor, _, _ = bvh.find_nearest(target)
        sz = random.uniform(0.05, 0.1)
        spot = to_object(f"Spot_{i}", ellipsoid(sz, 0.02, sz * random.uniform(0.7, 1.1), 16, 10), "spot")
        place_on(spot, loc, nor, sink=0.008)

    # ---------- Ekor ----------
    if spec.get("tail") == "lizard":
        # Ekor panjang menyapu lantai ke samping, lalu ujungnya naik & melingkar ke dalam (seperti referensi)
        pts = [Vector((0, 0, 0)), Vector((0.5, 0.12, -0.12)), Vector((1.0, 0.05, -0.15)), Vector((1.45, -0.15, -0.1)),
               Vector((1.78, -0.4, 0.08)), Vector((1.9, -0.58, 0.42)), Vector((1.8, -0.62, 0.72)), Vector((1.58, -0.56, 0.82)),
               Vector((1.42, -0.48, 0.7))]
        pts = [Vector((-q.x * 0.8, q.y, q.z * 0.9)) for q in pts]  # melingkar ke kiri (sisi mouse di kanan)
        tail = to_object("Tail", tube(smooth_path(pts), lambda t: 0.27 * (1 - t) ** 1.1 + 0.03, 16), "fur")
        tail.location = (-0.25, 0.4, 0.3)
    elif spec.get("tail") == "monkey":
        # Ekor panjang tipis: keluar dari belakang, naik di sisi kiri, ujungnya melingkar (spiral)
        pts = [Vector((0, 0, 0)), Vector((0.35, 0.22, 0.05)), Vector((0.7, 0.28, 0.3)), Vector((0.85, 0.22, 0.7))]
        c0, r0 = Vector((0.7, 0.18, 0.95)), 0.2
        for i in range(1, 12):  # spiral ke dalam
            a = -0.2 + i * 0.5
            r = r0 * (1 - i / 14)
            pts.append(c0 + Vector((math.cos(a) * r, -0.02 * i, math.sin(a) * r)))
        pts = [Vector((-q.x, q.y, q.z)) for q in pts]
        tail = to_object("Tail", tube(smooth_path(pts), lambda t: 0.08 - 0.035 * t, 12), "fur")
        tail.location = (-0.35, 0.5, 0.3)
    elif spec.get("tail") == "cat":
        # Ekor panjang ramping keluar dari belakang, melengkung naik seperti tanda tanya di sisi kiri
        pts = [Vector((0, 0, 0)), Vector((0.35, 0.18, 0.02)), Vector((0.68, 0.22, 0.18)), Vector((0.85, 0.16, 0.5)),
               Vector((0.86, 0.05, 0.85)), Vector((0.74, -0.04, 1.08)), Vector((0.56, -0.06, 1.14))]
        pts = [Vector((-q.x, q.y, q.z)) for q in pts]
        tail = to_object("Tail", tube(smooth_path(pts), lambda t: 0.11 - 0.03 * t, 14), "fur")
        tail.location = (-0.4, 0.55, 0.3)
    elif spec.get("tail") == "gecko":
        # Ekor gemuk melengkung ke kanan belakang, ujungnya melingkar naik
        pts = [Vector((0, 0, 0)), Vector((0.45, 0.05, -0.02)), Vector((0.85, -0.05, 0.0)), Vector((1.12, -0.3, 0.08)),
               Vector((1.2, -0.58, 0.28)), Vector((1.1, -0.68, 0.5)), Vector((0.98, -0.6, 0.6))]
        tail = to_object("Tail", tube(pts, lambda t: 0.24 * (1 - t) ** 0.8 + 0.04, 14), "fur")
        tail.location = (0.75, 0.55, 0.28)
        # Cincin gelap melingkari ekor (ciri khas leopard gecko)
        for i, k in enumerate((1.5, 2.5, 3.5, 4.5)):
            j = int(k)
            c = pts[j].lerp(pts[j + 1], k - j)
            tang = (pts[j + 1] - pts[j]).normalized()
            rr = (0.24 * (1 - k / 6) ** 0.8 + 0.04) * 1.02
            up = Vector((0, 0, 1)) if abs(tang.z) < 0.9 else Vector((1, 0, 0))
            a_ = tang.cross(up).normalized()
            b_ = tang.cross(a_).normalized()
            ring = [c + rr * (math.cos(q / 24 * 2 * math.pi) * a_ + math.sin(q / 24 * 2 * math.pi) * b_) for q in range(25)]
            to_object(f"TailBand_{i}", tube(ring, 0.05 * (1 - k / 8), 8, caps=False), "spot", parent=tail)
    elif spec.get("tail") == "axolotl":
        pts = [Vector((0, 0, 0)), Vector((-0.35, 0.1, 0.0)), Vector((-0.7, 0.1, 0.05)), Vector((-0.98, -0.05, 0.12)), Vector((-1.12, -0.25, 0.2))]
        tail = to_object("Tail", tube(pts, lambda t: 0.2 * (1 - t) + 0.04, 12), "fur")
        tail.location = (-0.5, 0.5, 0.4)
        fin = to_object("TailFin", ellipsoid(0.6, 0.03, 0.2, 24, 12), "gill", parent=tail)
        fin.location = (-0.7, 0.0, 0.2)
        fin.rotation_euler = (0, 0.12, -0.35)

    if spec.get("crest"):  # sirip punggung tipis dari ubun-ubun ke belakang
        crest = to_object("Crest", ellipsoid(0.035, 0.75, 0.16, 24, 16), "gill")
        crest.location = (0, 0.55, center.z + rz * 0.86)
        crest.rotation_euler = (-0.45, 0, 0)

    # ---------- Kaki belakang: menempel ke tulang root (diam di lantai) ----------
    feet = spec.get("feet")
    if feet:
        for side, tag in ((-1, "L"), (1, "R")):
            fx = spec.get("feet_x", 0.5)
            hit, n_, _, _ = bvh.ray_cast(Vector((side * fx, -5, 0.4)), Vector((0, 1, 0)))
            base = Vector((side * fx, (hit.y if hit else -0.6) + 0.12, 0.13))
            if feet == "small":  # hamster: kaki mungil pink
                foot = to_object(f"Foot_{tag}", ellipsoid(0.17, 0.22, 0.09), "pad")
                for i, x in enumerate((-0.08, 0.0, 0.08)):
                    t = to_object(f"FootToe_{tag}_{i}", ellipsoid(0.045, 0.05, 0.04, 12, 8), "pad", parent=foot)
                    t.location = (x, -0.2, 0.0)
            elif feet == "shoes":  # manusia: sepatu kets membulat dengan sol terang
                foot = to_object(f"Foot_{tag}", ellipsoid(0.16, 0.25, 0.11), "shoe")
                sole = to_object(f"FootSole_{tag}", ellipsoid(0.165, 0.255, 0.04, 24, 10), "tooth", parent=foot)
                sole.location = (0, 0, -0.07)
                base.y -= 0.04
            elif feet == "long":  # kelinci: kaki panjang berbulu
                foot = to_object(f"Foot_{tag}", ellipsoid(0.2, 0.34, 0.11), "limb")
                pad_ = to_object(f"FootPad_{tag}", ellipsoid(0.08, 0.06, 0.03, 16, 10), "pad", parent=foot)
                pad_.location = (0, -0.26, 0.08)
                base.y -= 0.08
            else:  # kadal / axolotl: kaki dengan jari menyebar
                foot = to_object(f"Foot_{tag}", ellipsoid(0.16, 0.17, 0.1), "limb")
                spread = (-62, -30, 0, 30, 62) if feet == "toes" else (-45, -15, 15, 45)
                toe_r, toe_len = (0.03, 0.33) if feet == "toes" else (0.035, 0.27)
                for i, ang in enumerate(spread):
                    r_ = math.radians(ang * side)
                    d = Vector((math.sin(r_), -math.cos(r_), 0))
                    to_object(f"FootToe_{tag}_{i}", tube([d * 0.1, d * toe_len], toe_r, 8), "limb", parent=foot)
                    if feet == "toes":
                        tip = to_object(f"FootBean_{tag}_{i}", ellipsoid(0.048, 0.048, 0.035, 16, 10), "pad", parent=foot)
                        tip.location = d * (toe_len + 0.02)
            foot.location = base
            foot.rotation_euler = (0, 0, side * 0.35)
            if spec.get("legs") == "bent":  # kadal: kuda-kuda lebar, paha keluar lalu turun ke kaki
                hx = spec.get("hip_x", 0.4)
                hip = Vector((side * hx, 0.0, 0.5))
                knee = Vector((side * (hx + 0.36), -0.12, 0.44))
                to_object(f"Leg_{tag}", tube([hip, (hip + knee) / 2 + Vector((0, 0, 0.05)), knee, (knee + base) / 2, base + Vector((0, 0, 0.05))],
                                            lambda t: 0.12 - 0.04 * t, 12), "limb")
            elif spec.get("legs") == "pants":  # manusia: kaki bercelana dari pinggul ke sepatu
                hx = spec.get("hip_x", 0.22)
                hip = Vector((side * hx, 0.02, 0.48))
                to_object(f"Leg_{tag}", tube([hip, (hip + base) / 2, base + Vector((0, 0.04, 0.08))],
                                            lambda t: 0.15 - 0.03 * t, 14), "pants")
            elif spec.get("legs") == "dangle":  # axolotl: melayang, kaki menggantung
                foot.location = Vector((side * fx, -0.25, 0.12))
                foot.rotation_euler = (-1.0, 0, side * 0.5)

    # ---------- Templat kaki depan ----------
    paw = to_object("Paw", ellipsoid(0.21, 0.2, 0.14), spec.get("paw_mat", "limb"))
    if spec["paw"] == "beans":
        for i, (x, y) in enumerate(((-0.09, -0.1), (0.0, -0.14), (0.09, -0.1))):
            b = to_object(f"PawBean_{i}", ellipsoid(0.045, 0.04, 0.03, 16, 10), "pad", parent=paw)
            b.location = (x, y, 0.1)
        big = to_object("PawBean_big", ellipsoid(0.08, 0.06, 0.03, 16, 10), "pad", parent=paw)
        big.location = (0, 0.01, 0.12)
    elif spec["paw"] == "hand":  # manusia: empat jari pendek membulat + jempol di samping
        for i, a in enumerate((-30, -10, 10, 30)):
            r = math.radians(a)
            d = Vector((math.sin(r), -math.cos(r), 0))
            to_object(f"PawFinger_{i}", tube([d * 0.12, d * 0.27], 0.045, 8), spec.get("paw_mat", "limb"), parent=paw)
        thumb = to_object("PawThumb", tube([Vector((0.12, -0.04, 0)), Vector((0.24, -0.12, 0))], 0.05, 8), spec.get("paw_mat", "limb"), parent=paw)
    elif spec["paw"] == "toes":  # jari kadal: lima jari kurus menyebar dengan ujung bulat kecil
        for i, a in enumerate((-62, -30, 0, 30, 62)):
            r = math.radians(a)
            d = Vector((math.sin(r), -math.cos(r), 0))
            to_object(f"PawToe_{i}", tube([d * 0.1, d * 0.3], 0.026, 8), "limb", parent=paw)
            tip = to_object(f"PawBean_{i}", ellipsoid(0.042, 0.042, 0.032, 16, 10), "pad", parent=paw)
            tip.location = d * 0.31 + Vector((0, 0, 0.005))
    else:  # jari axolotl: empat jari kecil membulat
        for i, a in enumerate((-45, -15, 15, 45)):
            r = math.radians(a)
            d = Vector((math.sin(r), -math.cos(r), 0))
            to_object(f"PawFinger_{i}", tube([d * 0.12, d * 0.26], 0.04, 8), "limb", parent=paw)
    paw.location = (0, 0, -3)

    # ---------- Rig: root -> body -> head ----------
    rig_data = bpy.data.armatures.new("Rig")
    rig = bpy.data.objects.new("Rig", rig_data)
    COL.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    eb = rig_data.edit_bones
    b_root = eb.new("root")
    b_root.head, b_root.tail = (0, 0, 0), (0, 0, 0.3)
    b_body = eb.new("body")
    b_body.head, b_body.tail = (0, 0, 0.3), (0, 0, 1.15 + dz)
    b_body.parent = b_root
    b_head = eb.new("head")
    b_head.head, b_head.tail = (0, 0, 1.15 + dz), (0, 0, 2.3 + dz)
    b_head.parent = b_body
    bpy.ops.object.mode_set(mode="OBJECT")

    band = spec.get("head_band", (0.5 + dz, 0.95 + dz))

    def skin(ob):
        g_body = ob.vertex_groups.new(name="body")
        g_head = ob.vertex_groups.new(name="head")
        mw = ob.matrix_world
        for v in ob.data.vertices:
            # Penuh ke kepala mulai setinggi mulut, supaya fitur wajah (anak tulang head) tidak tenggelam.
            w = smoothstep(*band, (mw @ v.co).z)
            g_head.add([v.index], w, "REPLACE")
            g_body.add([v.index], 1 - w, "REPLACE")
        mod = ob.modifiers.new("Armature", "ARMATURE")
        mod.object = rig
        keep = ob.matrix_world.copy()
        ob.parent = rig
        ob.matrix_world = keep

    def attach(ob, bone):
        keep = ob.matrix_world.copy()
        ob.parent = rig
        ob.parent_type = "BONE"
        ob.parent_bone = bone
        bpy.context.view_layer.update()
        ob.matrix_world = keep

    skin(body)
    skin(belly)
    for sh in extra_shells:
        skin(sh)
    for ob in list(COL.objects):
        if ob.type != "MESH" or ob.parent is not None or ob.name in ("Body", "Belly", "Paw") or ob in extra_shells:
            continue
        if ob.name.startswith(("Foot_", "Leg_")):
            attach(ob, "root")
            continue
        low = ob.name == "Tail" or (ob.name.startswith("Spot_") and ob.location.z < 0.95 + dz)
        attach(ob, "body" if low else "head")

    # ---------- Ekspor ----------
    out = os.path.join(OUT_DIR, f"{cid}.glb")
    bpy.ops.export_scene.gltf(
        filepath=out, export_format="GLB", export_yup=True, export_apply=False,
        export_skins=True, export_morph=True, export_texcoords=False,
        export_animations=False, export_cameras=False, export_lights=False,
    )
    if BLEND_DIR:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.join(BLEND_DIR, f"{cid}.blend"))
    print(f"Karakter {cid} diekspor ke {out}")


for cid, spec in SPECS.items():
    if not ONLY or cid in ONLY:
        build(cid, spec)

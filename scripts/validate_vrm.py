#!/usr/bin/env python3
"""Validate a VRM 1.0 GLB for the TiazenTalk Alex avatar pipeline.

Uses only Python's standard library so it can run in CI and on low-spec PCs.
This checks file structure and rig/expression compatibility; it cannot judge
visual quality, animation feel, or actual browser rendering.
"""
from __future__ import annotations

import argparse
import json
import struct
import sys
from pathlib import Path

MAX_BYTES = 20 * 1024 * 1024
REQUIRED_BONES = {"hips", "spine", "head", "leftUpperArm", "rightUpperArm"}
REQUIRED_EXPRESSIONS = {"aa", "ih", "ou", "ee", "blink"}


def read_glb(path: Path) -> dict:
    data = path.read_bytes()
    if len(data) < 20:
        raise ValueError("File is too small to be a valid GLB.")
    magic, version, declared_length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF":
        raise ValueError("Not a GLB file (missing glTF magic header).")
    if version != 2:
        raise ValueError(f"Unsupported GLB container version: {version}; expected 2.")
    if declared_length != len(data):
        raise ValueError(f"GLB length mismatch: header says {declared_length}, file has {len(data)} bytes.")

    offset = 12
    while offset + 8 <= len(data):
        chunk_length, chunk_type = struct.unpack_from("<I4s", data, offset)
        offset += 8
        chunk = data[offset:offset + chunk_length]
        if len(chunk) != chunk_length:
            raise ValueError("Truncated GLB chunk.")
        offset += chunk_length
        if chunk_type == b"JSON":
            return json.loads(chunk.decode("utf-8").rstrip(" \t\r\n\0"))
    raise ValueError("GLB has no JSON chunk.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("vrm", type=Path, help="Path to a .vrm (VRM 1.0 GLB) file")
    args = parser.parse_args()
    path = args.vrm
    errors: list[str] = []
    warnings: list[str] = []

    if not path.is_file():
        print(f"FAIL: file not found: {path}")
        return 1

    size = path.stat().st_size
    if size > MAX_BYTES:
        errors.append(f"File is {size / 1024 / 1024:.1f} MiB; limit is 20 MiB.")
    else:
        print(f"PASS: file size {size / 1024 / 1024:.2f} MiB (limit 20 MiB)")

    try:
        gltf = read_glb(path)
    except (OSError, ValueError, json.JSONDecodeError, UnicodeDecodeError) as exc:
        print(f"FAIL: {exc}")
        return 1

    extensions = gltf.get("extensions", {})
    vrm = extensions.get("VRMC_vrm")
    used = set(gltf.get("extensionsUsed", []))
    if not vrm or "VRMC_vrm" not in used:
        errors.append("Missing VRMC_vrm extension; expected a VRM 1.0 model.")
    else:
        print("PASS: VRM 1.0 extension found")

    humanoid = (vrm or {}).get("humanoid", {})
    bones = set((humanoid.get("humanBones") or {}).keys())
    missing_bones = sorted(REQUIRED_BONES - bones)
    if missing_bones:
        errors.append("Missing required humanoid bones: " + ", ".join(missing_bones))
    else:
        print("PASS: core humanoid bones found")

    expressions = (vrm or {}).get("expressions", {})
    preset = expressions.get("preset", {})
    expression_names = set(preset.keys())
    missing_expressions = sorted(REQUIRED_EXPRESSIONS - expression_names)
    if missing_expressions:
        errors.append("Missing facial expressions: " + ", ".join(missing_expressions))
    else:
        print("PASS: mouth and blink expressions found")

    mesh_count = len(gltf.get("meshes", []))
    material_count = len(gltf.get("materials", []))
    print(f"INFO: {mesh_count} meshes, {material_count} materials")
    if material_count > 16:
        warnings.append(f"{material_count} materials exceeds the 16-material performance target.")

    if errors:
        for item in errors:
            print("FAIL:", item)
        for item in warnings:
            print("WARN:", item)
        return 1

    for item in warnings:
        print("WARN:", item)
    print("PASS: structural and Alex compatibility checks passed.")
    print("NOTE: preview visually and test on mobile before replacing the live avatar.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

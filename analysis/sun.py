"""When does direct sunlight pass through the cave doors?

Site: Barabar, latitude 25.0126 N. Year about 250 BCE (tilt of the Earth 23.73 deg).
A door is a tunnel through the rock wall: width w, height h, depth d, facing azimuth A
(degrees east of north). Sun rays reach the room only if they pass the whole tunnel.

Door directions come from the satellite image (rock faces) and the site plan in the
Lazime report. They are good to about 7-15 deg, so each door is tested over that range.

Run:  python sun.py
"""
import numpy as np

LAT = np.radians(25.0126)
EPS = np.radians(23.4393 + 0.0130 * 22.5)          # obliquity about 250 BCE

# name, facing azimuth, its uncertainty, width (mean of sill and top), height, tunnel depth  [m]
# Barabar rock ("whale-back", 25.0058 N 85.0631 E): long axis 127 deg on the satellite image.
# Sudama and Lomas Rishi open on its south-west face; Karan Chopar on the north-east face,
# turned by 16.5 deg against Sudama (plan in the Lazime report).
DOORS = [
    ("Sudama (south-west face)",       218, 7, 0.99, 1.885, 1.6),
    ("Lomas Rishi (south-west face)",  218, 7, 0.85, 1.83, 1.5),   # door size assumed like the others
    ("Karan Chopar (north-east face)",  22, 8, 0.76, 1.832, 1.25),
    ("Gopika (south side of its hill)", 187, 15, 0.83, 1.826, 1.15),
]
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
MDAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]


def date_of(day):
    """day 0 = 1 January (seasonal calendar, solstice on 21 June / 21 December)."""
    day = int(round(day)) % 365
    for m, n in zip(MONTHS, MDAYS):
        if day < n:
            return f"{day + 1} {m}"
        day -= n


def sun(day, hour):
    """Sun altitude and azimuth [rad]. day 0 = 1 Jan, hour = local solar time."""
    lam = 2 * np.pi * (day - 79.0) / 365.0           # ecliptic longitude, 0 at the March equinox (about 21 March)
    dec = np.arcsin(np.sin(EPS) * np.sin(lam))
    H = np.radians(15 * (hour - 12))
    alt = np.arcsin(np.sin(LAT) * np.sin(dec) + np.cos(LAT) * np.cos(dec) * np.cos(H))
    az = np.arctan2(-np.cos(dec) * np.sin(H), np.sin(dec) * np.cos(LAT) - np.cos(dec) * np.sin(LAT) * np.cos(H))
    return alt, az % (2 * np.pi)


def lit(A, w, h, d, day, hours):
    """Share of the door opening through which sun reaches the room, and how far
    the light patch goes on the room floor [m], for each hour."""
    alt, az = sun(day, hours)
    da = (az - np.radians(A) + np.pi) % (2 * np.pi) - np.pi
    ok = (alt > np.radians(2)) & (np.abs(da) < np.radians(89))
    shift = d * np.abs(np.tan(da))                       # sideways move of a ray inside the tunnel
    drop = d * np.tan(alt) / np.maximum(np.cos(da), 1e-6)   # fall of a ray inside the tunnel
    frac = np.clip(1 - shift / w, 0, 1) * np.clip(1 - drop / h, 0, 1) * ok
    reach = np.where(frac > 0, h * np.cos(da) / np.maximum(np.tan(alt), 1e-6) - d, 0)
    return frac, reach


if __name__ == "__main__":
    hours = np.arange(4, 20, 1 / 60)
    print(f"Sunrise direction: summer solstice {np.degrees(np.arccos(np.sin(EPS)/np.cos(LAT))):.1f} deg, "
          f"winter solstice {np.degrees(np.arccos(-np.sin(EPS)/np.cos(LAT))):.1f} deg (east of north)")
    print(f"Sunset direction:  winter solstice {360-np.degrees(np.arccos(-np.sin(EPS)/np.cos(LAT))):.1f} deg, "
          f"summer solstice {360-np.degrees(np.arccos(np.sin(EPS)/np.cos(LAT))):.1f} deg")
    print(f"Sun height at noon: winter solstice {90-np.degrees(LAT)-np.degrees(EPS):.1f}, equinox {90-np.degrees(LAT):.1f}, "
          f"summer solstice {90-np.degrees(LAT)+np.degrees(EPS):.1f} deg\n")
    for name, A, err, w, h, d in DOORS:
        print(name)
        for dA in (-err, 0, err):
            days = []
            for day in range(365):
                frac, reach = lit(A + dA, w, h, d, day, hours)
                days.append((frac > 0.05).sum() / 60.0)          # hours per day with sun in the room
            days = np.array(days)
            on = np.where(days > 0)[0]
            if len(on) == 0:
                print(f"   facing {A+dA:3d} deg: sun never reaches the room")
                continue
            # season: longest run of days (the year wraps around)
            off = np.where(days == 0)[0]
            if len(off) == 0:
                season = "all year"
            else:
                start = (off[np.argmax(np.diff(np.r_[off, off[0] + 365]))] + 1) % 365
                season = f"{date_of(start)} to {date_of(start + len(on) - 1)}"
            best = int(np.argmax(days))
            frac, reach = lit(A + dA, w, h, d, best, hours)
            print(f"   facing {A+dA:3d} deg: sun in the room on {len(on)} days ({season}); "
                  f"most on {date_of(best)}: {days[best]:.1f} h, patch up to {reach.max():.1f} m into the room")
        print()

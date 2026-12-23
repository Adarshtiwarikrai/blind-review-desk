"""Demo data seed. Scaffold stub: the deterministic seed lands in Milestone 1 (Track A).

python -m app.seed --reset      wipe and reseed
python -m app.seed --if-empty   seed only when there are no users (used on container start)
"""

import argparse
import logging
from collections.abc import Sequence

logger = logging.getLogger("app.seed")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.seed", description="Seed demo data.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--reset", action="store_true", help="delete existing data, then seed")
    mode.add_argument("--if-empty", action="store_true", help="seed only when no users exist")
    parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s [%(name)s] %(message)s")
    logger.info("no seed data is defined yet; nothing to do")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

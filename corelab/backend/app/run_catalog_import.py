"""Import a staged P1 snapshot or refresh the OVER catalogue directly from P1."""
import argparse
import os
from pathlib import Path
import sys

from .catalog_import import import_snapshot_file
from .db import SessionLocal
from .p1_sync import download_snapshot, install_snapshot, over_organization_id, refresh_lock


def read_token(from_stdin):
    try:
        if from_stdin:
            return sys.stdin.read(4097)
        token_file = os.environ.get("P1_API_TOKEN_FILE")
        if token_file:
            with Path(token_file).open(encoding="utf-8") as stream:
                return stream.read(4097)
        return os.environ.get("P1_API_TOKEN", "")
    except (OSError, UnicodeError):
        raise ValueError("The P1 token file could not be read") from None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("snapshot", nargs="?", help="Path to a complete validated P1 snapshot")
    source.add_argument("--from-api", action="store_true", help="Refresh P1 offers for OVER")
    parser.add_argument("--check", action="store_true", help="Validate the remote snapshot without importing it")
    parser.add_argument("--token-stdin", action="store_true", help="Read the P1 token from standard input")
    args = parser.parse_args()
    if (args.check or args.token_stdin) and not args.from_api:
        parser.error("--check and --token-stdin require --from-api")

    if args.from_api:
        try:
            token = read_token(args.token_stdin)
            if args.check:
                snapshot = download_snapshot(token)
                print(f"P1 snapshot validated: products={snapshot['totalElements']} pages={snapshot['pagesFetched']}")
                return
            with SessionLocal() as session:
                organization_id = over_organization_id(session)
            if organization_id is None:
                raise ValueError("The active OVER organization could not be found")
            with refresh_lock(organization_id) as acquired:
                if not acquired:
                    print("P1 refresh already running")
                    return
                snapshot = download_snapshot(token)
                with SessionLocal.begin() as session:
                    result = install_snapshot(session, organization_id, snapshot)
        except ValueError as error:
            parser.exit(1, f"P1 refresh failed: {error}\n")
    else:
        with SessionLocal.begin() as session:
            result = import_snapshot_file(session, args.snapshot)

    print("Import completed: "
          f"products={result['products']} categories={result['categories']} "
          f"source=p1 downloaded_at={result['downloaded_at'].isoformat() if result['downloaded_at'] else 'unknown'}")


if __name__ == "__main__":
    main()

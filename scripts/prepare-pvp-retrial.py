#!/usr/bin/env python3
"""Prepare one explicitly named Warsong retrial; never delete consumed evidence.

Run against the stopped realm's worldserver.conf after separately validating
population, eligibility, caps and a rollback backup. Does not restart services.
"""
import argparse
import os
from pathlib import Path
import re
import tempfile


def validate_playerbots(text: str) -> None:
    required = {
        'RandomBotJoinBG': '1', 'RandomBotAutoJoinBG': '1',
        'RandomBotAutoJoinWSBrackets': '4', 'RandomBotAutoJoinBGWSCount': '1',
        **{f'RandomBotAutoJoinBG{name}Count': '0'
           for name in ('IC', 'EY', 'AV', 'AB', 'RatedArena2v2', 'RatedArena3v3', 'RatedArena5v5')},
    }
    for suffix, expected in required.items():
        key = 'AiPlayerbot.' + suffix
        values = re.findall(rf'^{re.escape(key)}\s*=\s*([^\n]*)$', text, re.M)
        allowed = {expected, f'"{expected}"'} if suffix.endswith('Brackets') else {expected}
        if len(values) != 1 or values[0].split('#', 1)[0].strip() not in allowed:
            raise ValueError(f'capped trial requires exactly one {key} = {expected}')


def prepare(text: str, trial: str, playerbots: str) -> str:
    validate_playerbots(playerbots)
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,47}", trial):
        raise ValueError("trial must be a short lowercase identifier")
    def replace(key: str, value: str) -> None:
        nonlocal text
        pattern = rf"^{re.escape(key)}\s*=.*$"
        if len(re.findall(pattern, text, re.M)) != 1:
            raise ValueError(f"expected exactly one active {key}")
        text = re.sub(pattern, f"{key} = {value}", text, flags=re.M)
    enabled = re.findall(r'^AiMmo\.PvpTrialEnabled\s*=\s*([^\n]*)$', text, re.M)
    if len(enabled) != 1 or enabled[0].strip() != '1':
        raise ValueError("existing native one-match guard must already be enabled")
    marker=f'/azerothcore/env/dist/logs/ai-mmo-pvp-{trial}'
    replace('AiMmo.PvpTrialMarker', f'"{marker}"')
    return text


def main() -> None:
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config',type=Path,required=True)
    parser.add_argument('--playerbot-config',type=Path,required=True)
    parser.add_argument('--logs',type=Path,required=True)
    parser.add_argument('--trial',required=True)
    parser.add_argument('--apply',action='store_true')
    args=parser.parse_args()
    before=args.config.read_text()
    after=prepare(before,args.trial,args.playerbot_config.read_text())
    if not args.logs.is_dir():
        raise ValueError('persistent log directory missing')
    if os.path.lexists(args.logs/f'ai-mmo-pvp-{args.trial}'):
        raise ValueError('trial already consumed; refusing to rearm')
    if after==before:
        raise ValueError('trial already configured; inspect its status instead')
    if args.apply:
        fd,path=tempfile.mkstemp(prefix='.pvp-config-',dir=args.config.parent)
        try:
            with os.fdopen(fd,'w') as output:
                output.write(after);output.flush();os.fsync(output.fileno())
            os.chmod(path,args.config.stat().st_mode & 0o777)
            os.replace(path,args.config)
        finally:
            if os.path.exists(path):os.unlink(path)
    print('Warsong trial configuration '+('prepared' if args.apply else 'validated (dry run)')+'; no admission or match claimed')


if __name__=='__main__':
    main()

#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import subprocess
import tempfile

script=Path(__file__).with_name('prepare-pvp-retrial.py')
spec=importlib.util.spec_from_file_location('retrial',script)
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
base='Other = retained\nAiMmo.PvpTrialEnabled = 1\nAiMmo.PvpTrialMarker = "old"\n'
settings={'RandomBotJoinBG':1,'RandomBotAutoJoinBG':1,'RandomBotAutoJoinWSBrackets':4,'RandomBotAutoJoinBGWSCount':1}
settings.update({f'RandomBotAutoJoinBG{name}Count':0 for name in ('IC','EY','AV','AB','RatedArena2v2','RatedArena3v3','RatedArena5v5')})
safe=''.join(f'AiPlayerbot.{key} = {value}\n' for key,value in settings.items())
assert 'Other = retained' in module.prepare(base,'ws50-trial-two',safe)
for name in ['', '../old', 'bad/name', 'x"', 'A', 'x'*49]:
    try:module.prepare(base,name,safe)
    except ValueError:pass
    else:raise AssertionError('invalid identifier accepted')
for text in [base.replace('Enabled = 1','Enabled = 0'),base+base,base.replace('AiMmo.PvpTrialMarker','Missing'),base+'AiMmo.PvpTrialEnabled = 0\n']:
    try:module.prepare(text,'valid',safe)
    except ValueError:pass
    else:raise AssertionError('invalid config accepted')
for key,value in settings.items():
    line=f'AiPlayerbot.{key} = {value}\n'
    for invalid in (safe.replace(line,''),safe+line,safe.replace(line,f'AiPlayerbot.{key} = 99\n'),safe.replace(line,f'AiPlayerbot.{key} = """{value}\n')):
        try:module.prepare(base,'valid',invalid)
        except ValueError:pass
        else:raise AssertionError('unsafe queue configuration accepted')
with tempfile.TemporaryDirectory() as directory:
    root=Path(directory);config=root/'worldserver.conf';config.write_text(base)
    old=root/'ai-mmo-pvp-old';old.mkdir()
    pb=root/'playerbots.conf';pb.write_text(safe)
    command=['python3',str(script),'--config',str(config),'--playerbot-config',str(pb),'--logs',str(root),'--trial','new']
    subprocess.run(command,check=True);assert config.read_text()==base
    subprocess.run(command+['--apply'],check=True)
    assert old.is_dir() and 'ai-mmo-pvp-new' in config.read_text()
    assert subprocess.run(command+['--apply'],capture_output=True).returncode!=0
    config.write_text(base);(root/'ai-mmo-pvp-new').mkdir()
    assert subprocess.run(command+['--apply'],capture_output=True).returncode!=0
    assert config.read_text()==base and old.is_dir()
    (root/'ai-mmo-pvp-new').rmdir()
    (root/'ai-mmo-pvp-new').symlink_to(root/'missing-evidence')
    assert subprocess.run(command+['--apply'],capture_output=True).returncode!=0
    assert config.read_text()==base, 'dangling evidence link must fail closed'
print('PASS: distinct trials, no consumed-marker rearm, dry run and strict configuration')

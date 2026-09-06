#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import subprocess
import tempfile

script=Path(__file__).with_name('prepare-pvp-retrial.py')
spec=importlib.util.spec_from_file_location('retrial',script)
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
base='Other = retained\nAiMmo.PvpTrialEnabled = 1\nAiMmo.PvpTrialMarker = "old"\n'
assert 'Other = retained' in module.prepare(base,'ws50-trial-two')
for name in ['', '../old', 'bad/name', 'x"', 'A', 'x'*49]:
    try:module.prepare(base,name)
    except ValueError:pass
    else:raise AssertionError('invalid identifier accepted')
for text in [base.replace('Enabled = 1','Enabled = 0'),base+base,base.replace('AiMmo.PvpTrialMarker','Missing')]:
    try:module.prepare(text,'valid')
    except ValueError:pass
    else:raise AssertionError('invalid config accepted')
with tempfile.TemporaryDirectory() as directory:
    root=Path(directory);config=root/'worldserver.conf';config.write_text(base)
    old=root/'ai-mmo-pvp-old';old.mkdir()
    command=['python3',str(script),'--config',str(config),'--logs',str(root),'--trial','new']
    subprocess.run(command,check=True);assert config.read_text()==base
    subprocess.run(command+['--apply'],check=True)
    assert old.is_dir() and 'ai-mmo-pvp-new' in config.read_text()
    assert subprocess.run(command+['--apply'],capture_output=True).returncode!=0
    config.write_text(base);(root/'ai-mmo-pvp-new').mkdir()
    assert subprocess.run(command+['--apply'],capture_output=True).returncode!=0
    assert config.read_text()==base and old.is_dir()
print('PASS: distinct trials, no consumed-marker rearm, dry run and strict configuration')

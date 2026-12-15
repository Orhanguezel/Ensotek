#!/usr/bin/env python3
"""Record resource measurements locally. Does not restart services or send data."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import time

STATE = Path('/var/lib/ensotek-resources/previous.json')
LOG = Path('/var/log/ensotek-resources/resources.jsonl')


def main():
    os.umask(0o077)
    previous = json.loads(STATE.read_text()) if STATE.exists() else {}
    boot_id = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    now = time.monotonic()
    if previous.get('boot_id') != boot_id:
        previous = {}
    memory = {}
    for line in Path('/proc/meminfo').read_text().splitlines():
        key, value = line.split(':', 1)
        if key in {'MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree'}:
            memory[key + '_kb'] = int(value.split()[0])
    apps = []
    process_state = {}
    hz = os.sysconf('SC_CLK_TCK')
    definitions = json.loads(Path('/root/.pm2/dump.pm2').read_text())
    mysql_pid = int(subprocess.check_output(
        ['systemctl', 'show', 'mysql.service', '-p', 'MainPID', '--value'], text=True
    ).strip())
    definitions.append({'name': 'mysql', 'pid': mysql_pid})
    for app in definitions:
        try:
            pid = int(app['pid']) if 'pid' in app else int(Path(app['pm_pid_path']).read_text().strip())
            root = Path('/proc') / str(pid)
            raw = (root / 'stat').read_text()
            fields = raw[raw.rindex(')') + 2:].split()
            ticks = int(fields[11]) + int(fields[12])
            identity = f"{pid}:{fields[19]}"
            item = {'app': app['name'], 'pid': pid}
            for line in (root / 'status').read_text().splitlines():
                if line.startswith('VmRSS:'):
                    item['rss_kb'] = int(line.split()[1])
            for line in (root / 'smaps_rollup').read_text().splitlines():
                if line.startswith('Pss:'):
                    item['pss_kb'] = int(line.split()[1])
            old = previous.get('processes', {}).get(identity)
            elapsed = now - previous.get('monotonic', now)
            if old is not None and elapsed > 0:
                item['cpu_percent'] = round(100 * (ticks - old) / hz / elapsed, 2)
            apps.append(item)
            process_state[identity] = ticks
        except (OSError, KeyError, ValueError):
            continue
    record = {
        'utc': datetime.now(timezone.utc).isoformat(),
        'boot_id': boot_id,
        'load': list(os.getloadavg()),
        'memory': memory,
        'memory_pressure': Path('/proc/pressure/memory').read_text().strip(),
        'apps': apps,
    }
    with LOG.open('a') as output:
        output.write(json.dumps(record, separators=(',', ':')) + '\n')
    temporary = STATE.with_suffix('.tmp')
    temporary.write_text(json.dumps({'boot_id': boot_id, 'monotonic': now, 'processes': process_state}))
    temporary.replace(STATE)


if __name__ == '__main__':
    main()

# Runs INSIDE the sandbox (CPython on WebAssembly). It loads the candidate's code, calls their function
# for every test case and writes the raw return values to /work/output.jsonl. It never decides pass or
# fail: the host compares the values with the expected ones.
import sys, json, io, math, copy

OUT = open('/work/output.jsonl', 'w')


def emit(obj):
    OUT.write(json.dumps(obj) + '\n')
    OUT.flush()


def enc(v, depth=0):
    if depth > 50:
        raise ValueError('value is nested too deeply')
    if v is None or isinstance(v, (bool, str)):
        return v
    if isinstance(v, int):
        return v
    if isinstance(v, float):
        if math.isnan(v):
            return {'$': 'nan'}
        if math.isinf(v):
            return {'$': 'inf' if v > 0 else '-inf'}
        return v
    if isinstance(v, (list, tuple)):
        return [enc(x, depth + 1) for x in v]
    if isinstance(v, (set, frozenset)):
        items = [enc(x, depth + 1) for x in v]
        try:
            return sorted(items)
        except TypeError:
            return sorted(items, key=lambda x: json.dumps(x))
    if isinstance(v, dict):
        return {str(k): enc(x, depth + 1) for k, x in v.items()}
    raise TypeError('cannot return a value of type ' + type(v).__name__)


def short(e):
    tb = e.__traceback__
    line = None
    while tb is not None:
        if tb.tb_frame.f_code.co_filename == '<solution>':
            line = tb.tb_lineno
        tb = tb.tb_next
    where = ' (line %d)' % line if line else ''
    return (type(e).__name__ + ': ' + str(e))[:300] + where


with open('/work/input.json') as f:
    spec = json.load(f)

capture = io.StringIO()
sys.stdout = capture
sys.stderr = capture
ns = {'__name__': 'solution'}

try:
    exec(compile(spec['code'], '<solution>', 'exec'), ns)
except BaseException as e:
    emit({'phase': 'load', 'error': short(e)})
    sys.exit(0)

fn = ns.get(spec['entrypoint'])
if not callable(fn):
    emit({'phase': 'load', 'error': "Define a function named '%s'." % spec['entrypoint']})
    sys.exit(0)

for i, case in enumerate(spec['cases']):
    capture.seek(0)
    capture.truncate(0)
    args = copy.deepcopy(case.get('args', []))
    try:
        value = enc(fn(*args))
        emit({'i': i, 'ok': True, 'value': value, 'stdout': capture.getvalue()[:2000]})
    except BaseException as e:
        emit({'i': i, 'ok': False, 'error': short(e), 'stdout': capture.getvalue()[:2000]})

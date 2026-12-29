#!/usr/bin/env python3
# Workdesk — keeps Whisper loaded while the desk's mic is in use, so your words show while you speak.
# The desk app starts it through `node bridge.mjs stt-serve`. One JSON line in, one JSON line out:
#   in : {"id": 3, "file": "~/.workdesk/voice/<x>.webm", "live": true}
#   out: {"k": "text", "id": 3, "text": "..."}        (the recording is deleted right after)
# It only reads recordings inside ~/.workdesk/voice, runs only on this Mac, and quits when the desk
# closes or after 30 minutes without a request.
import json, os, re, select, sys, time, warnings

warnings.filterwarnings('ignore')
VOICE = os.path.realpath(sys.argv[1])
NOISE = re.compile(r'^(you|thank you\.?|thanks for watching!?|bye\.?|\.+|\[.*\]|\(.*\))$', re.I)
OK = re.compile(r'\.(webm|ogg|m4a|mp4|wav)$')


def say(o):
    sys.stdout.write(json.dumps(o) + '\n')
    sys.stdout.flush()


try:
    import whisper
    model = whisper.load_model(os.environ.get('WD_STT_MODEL', 'base.en'))
except Exception as e:  # noqa: BLE001
    say({'k': 'error', 'x': 'Whisper didn’t load: ' + str(e)[-200:]})
    sys.exit(1)
try:  # leftovers from a desk that closed mid-recording
    for n in os.listdir(VOICE):
        p = os.path.join(VOICE, n)
        if os.path.isfile(p) and time.time() - os.path.getmtime(p) > 900:
            os.unlink(p)
except OSError:
    pass
say({'k': 'ready'})

while True:
    r, _, _ = select.select([sys.stdin], [], [], 1800)
    if not r:
        break  # 30 minutes quiet
    line = sys.stdin.readline()
    if not line:
        break  # the desk closed
    try:
        q = json.loads(line)
    except ValueError:
        continue
    rid, f = q.get('id'), os.path.realpath(str(q.get('file') or ''))
    if not f.startswith(VOICE + os.sep) or not OK.search(f) or not os.path.isfile(f):
        say({'k': 'text', 'id': rid, 'ok': False, 'x': 'No recording to read.'})
        continue  # never touch anything outside the voice folder
    try:
        opts = dict(language='en', fp16=False, condition_on_previous_text=False)
        if q.get('live'):
            opts['temperature'] = 0.0
        t = ' '.join(model.transcribe(f, **opts).get('text', '').split())
        say({'k': 'text', 'id': rid, 'ok': True, 'text': '' if NOISE.match(t) else t})
    except Exception as e:  # noqa: BLE001
        say({'k': 'text', 'id': rid, 'ok': False, 'x': 'Couldn’t turn the recording into text: ' + str(e)[-200:]})
    finally:
        try:
            os.unlink(f)
        except OSError:
            pass

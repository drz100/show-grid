import pathlib, shutil
src = pathlib.Path('src'); dist = pathlib.Path('dist'); prev = pathlib.Path('preview'); prev.mkdir(exist_ok=True)
css = (src/'app.css').read_text(); body = (src/'body.html').read_text(); js = (src/'app.js').read_text()
head_common = '<title>Season Grid</title>\n<meta name="claude:viewport-fit-sides" content="cover">\n'
pwa = f'''<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
{head_common}<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Season Grid">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="theme-color" content="#171a21">
<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="icon-180.png">
<style>:root{{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}}
{css}</style>
</head><body>
{body}
<script>{js}</script>
</body></html>
'''
(dist/'index.html').write_text(pwa)
for f in ('sw.js','manifest.webmanifest'): shutil.copy(src/f, dist/f)
(prev/'index.html').write_text(head_common + '<style>\n' + css + '</style>\n' + body + '\n<script>' + js + '</script>\n')
print('ok')
import re, json
_v = re.search(r"const APP_VERSION = '(\d+)', APP_NOTE = '([^']*)'", js)
_l = re.search(r"const APP_LABEL = '([^']+)'", js)
(dist/'version.json').write_text(json.dumps({'version': _v.group(1), 'label': _l.group(1) if _l else _v.group(1), 'note': 'New: ' + _v.group(2).split(',')[0] + '.'}))
print('version', _v.group(1))

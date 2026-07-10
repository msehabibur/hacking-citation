#!/usr/bin/env python3
"""Compile the Software Impacts draft (with figures) via texlive.net.

texlive.net's latexcgi only accepts text uploads, so binary figures are
embedded in the .tex as base64 and decoded by LuaLaTeX at compile time.

Usage: python3 build_pdf.py
"""
import base64
import re
import urllib.request
import uuid

TEX = 'software-impacts-draft.tex'
FIGS = ['fig1_workflow.png', 'fig2_dashboard.png']
OUT = 'software-impacts-draft.pdf'


def lua_embed(figs):
    chunks = []
    # NOTE: inside \directlua, TeX treats %, #, ^ and Lua comments specially,
    # so the decoder below avoids all of them (fmod instead of %, explicit
    # counters instead of #t, literal powers instead of 2^n, no -- comments).
    chunks.append(r'''\directlua{
local function b64dec(data)
  local a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  local map = {}
  for i = 1, 64 do map[string.byte(a, i)] = i - 1 end
  map[string.byte('=')] = 0
  local out = {}
  local n = 0
  local acc = {0, 0, 0, 0}
  local m = 0
  for i = 1, string.len(data) do
    local v = map[string.byte(data, i)]
    if v then
      m = m + 1
      acc[m] = v
      if m == 4 then
        local x = acc[1] * 262144 + acc[2] * 4096 + acc[3] * 64 + acc[4]
        n = n + 1
        out[n] = string.char(math.floor(x / 65536))
        n = n + 1
        out[n] = string.char(math.fmod(math.floor(x / 256), 256))
        n = n + 1
        out[n] = string.char(math.fmod(x, 256))
        m = 0
      end
    end
  end
  local pad = 0
  if string.sub(data, -2) == '==' then pad = 2 elseif string.sub(data, -1) == '=' then pad = 1 end
  local s = table.concat(out)
  if pad > 0 then s = string.sub(s, 1, string.len(s) - pad) end
  return s
end
local function writefig(name, data)
  local f = io.open(name, 'wb')
  f:write(b64dec(data))
  f:close()
end''')
    for fig in figs:
        b64 = base64.b64encode(open(fig, 'rb').read()).decode()
        lines = '\n'.join(b64[i:i+4000] for i in range(0, len(b64), 4000))
        chunks.append(f"writefig('{fig}', [[\n{lines}\n]])")
    chunks.append('}')
    return '\n'.join(chunks)


def main():
    tex = open(TEX).read()
    embed = lua_embed(FIGS)
    tex = tex.replace(r'\begin{document}', embed + '\n\\begin{document}', 1)

    boundary = uuid.uuid4().hex
    def part(name, value, filename=None):
        h = f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"'
        if filename:
            h += f'; filename="{filename}"'
        return (h + '\r\n\r\n').encode() + (value if isinstance(value, bytes) else value.encode()) + b'\r\n'

    body = part('filecontents[]', tex) + part('filename[]', 'document.tex')
    body += part('engine', 'lualatex') + part('return', 'pdf')
    body += f'--{boundary}--\r\n'.encode()
    req = urllib.request.Request(
        'https://texlive.net/cgi-bin/latexcgi', data=body,
        headers={'Content-Type': f'multipart/form-data; boundary={boundary}',
                 'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=300) as r:
        data = r.read()
    if data[:4] == b'%PDF':
        open(OUT, 'wb').write(data)
        print('PDF ok:', OUT, len(data), 'bytes')
    else:
        txt = data.decode('utf-8', 'replace')
        errs = [l for l in txt.splitlines() if l.startswith('!')]
        print('COMPILE FAILED'); print('\n'.join(errs[:8])); print(txt[-500:])


if __name__ == '__main__':
    main()

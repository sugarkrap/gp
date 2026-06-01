const fs = require('fs');
const p = 'src/app/components/editor/components/terrain-editor/services/terrain-objects.service.ts';
let c = fs.readFileSync(p, 'utf8');
const lines = c.split('\n');
const res = [];
for (let i = 0; i < lines.length; i++) {
  res.push(lines[i]);
  const next = lines[i + 1] || '';
  const hasShadowBlur = lines[i].includes('shadowBlur: 0,');
  const nextHasBaked = next.includes('shadowBaked');
  if (hasShadowBlur && !nextHasBaked) {
    const ind = lines[i].match(/^(\s*)/)[1];
    res.push(ind + 'shadowBaked: false,');
  }
}
fs.writeFileSync(p, res.join('\n'));
console.log('done');

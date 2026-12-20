export const square = { width: 1000, height: 1000 };
export function hand(pose = 'pointing', degrees = 0, size = 0.1) {
  const points = [[0,0],[-0.4,-0.2],[-0.6,-0.4],[-0.8,-0.6],[-1,-0.8]];
  for (let i = 0; i < 4; i++) {
    const x = (i - 1) * 0.35;
    const straight = pose === 'open' || (i === 0 && ['V','pointing','trigger','pinch'].includes(pose)) || (i === 1 && pose === 'V');
    points.push([x,-1], [x,-1.4], [x, straight ? -1.7 : -1.1], [x,straight ? -2 : -0.86]);
  }
  if (pose === 'trigger') points[4] = points[10];
  if (pose === 'pinch') points[4] = points[8];
  if (pose === 'up' || pose === 'down') points[4] = [-1,pose === 'up' ? -1.6 : 0.7];
  const a = degrees * Math.PI / 180;
  return points.map(([x,y]) => ({
    x: 0.5 + size * (x*Math.cos(a) + y*Math.sin(a)),
    y: 0.6 + size * (y*Math.cos(a) - x*Math.sin(a)), z: 0,
  }));
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOrthogonalWaypoints, segmentIntersection, computeLineJumpers, polylineToSvgPathWithJumpers,
  orthogonalizePolyline, polylineMidpoint, simplifyPolyline,
} from '../src/core/routing.js';

const axisAligned = (points) => points.every((p, i) => i === 0 || p.x === points[i - 1].x || p.y === points[i - 1].y);
const noZeroSegments = (points) => points.every((p, i) => i === 0 || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
const P = (x, y) => ({ x, y });

test('buildOrthogonalWaypoints: every segment is axis-aligned for all side combinations', () => {
  const sides = ['left', 'right', 'top', 'bottom'];
  const targets = [P(300, 40), P(300, 240), P(-200, 40), P(-200, -160), P(0, 200), P(0, -200), P(100, 0), P(0, 0)];
  for (const sp of sides) {
    for (const tp of sides) {
      for (const target of targets) {
        const route = buildOrthogonalWaypoints(P(100, 100), target, sp, tp);
        assert.ok(route.length >= 2, `${sp}->${tp} ${JSON.stringify(target)}`);
        assert.deepEqual(route[0], P(100, 100));
        assert.deepEqual(route[route.length - 1], target);
        assert.ok(axisAligned(route), `${sp}->${tp} ${JSON.stringify(target)} => ${JSON.stringify(route)}`);
        assert.ok(noZeroSegments(route), 'no duplicate points');
      }
    }
  }
});

test('buildOrthogonalWaypoints: classic shapes', () => {
  assert.deepEqual(buildOrthogonalWaypoints(P(0, 0), P(100, 0), 'right', 'left'), [P(0, 0), P(100, 0)]);
  assert.deepEqual(buildOrthogonalWaypoints(P(0, 0), P(100, 60), 'right', 'left'), [P(0, 0), P(50, 0), P(50, 60), P(100, 60)]);
  assert.deepEqual(buildOrthogonalWaypoints(P(0, 0), P(100, 60), 'right', 'top'), [P(0, 0), P(100, 0), P(100, 60)]);
  // target behind a right-facing source: leaves through the stub, never doubles back through the source
  const behind = buildOrthogonalWaypoints(P(200, 0), P(0, 100), 'right', 'left');
  assert.equal(behind[1].x > 200, true);
  assert.ok(axisAligned(behind));
  // vertical-to-vertical
  assert.deepEqual(buildOrthogonalWaypoints(P(0, 0), P(60, 100), 'bottom', 'top'), [P(0, 0), P(0, 50), P(60, 50), P(60, 100)]);
});

test('buildOrthogonalWaypoints: tolerates missing sides and bad input', () => {
  assert.ok(axisAligned(buildOrthogonalWaypoints(P(0, 0), P(50, 50))));
  assert.deepEqual(buildOrthogonalWaypoints(P(0, 0), { x: NaN, y: 1 }), [P(0, 0)]);
});

test('segmentIntersection: perpendicular interior crossings are detected (either argument order)', () => {
  assert.deepEqual(segmentIntersection(P(0, 5), P(10, 5), P(4, 0), P(4, 10)), P(4, 5));
  assert.deepEqual(segmentIntersection(P(4, 0), P(4, 10), P(0, 5), P(10, 5)), P(4, 5));
  assert.deepEqual(segmentIntersection(P(10, 5), P(0, 5), P(4, 10), P(4, 0)), P(4, 5)); // reversed direction
});

test('segmentIntersection: endpoint touches, T-junctions, collinear, parallel and diagonal return null', () => {
  assert.equal(segmentIntersection(P(0, 5), P(10, 5), P(10, 0), P(10, 10)), null); // vertical sits on the horizontal's end
  assert.equal(segmentIntersection(P(0, 5), P(10, 5), P(4, 5), P(4, 10)), null); // T: vertical ends on the horizontal
  assert.equal(segmentIntersection(P(0, 5), P(10, 5), P(0, 5), P(0, 10)), null); // shared endpoint
  assert.equal(segmentIntersection(P(0, 5), P(10, 5), P(5, 5), P(15, 5)), null); // collinear overlap
  assert.equal(segmentIntersection(P(0, 5), P(10, 5), P(0, 8), P(10, 8)), null); // parallel
  assert.equal(segmentIntersection(P(0, 0), P(10, 10), P(0, 10), P(10, 0)), null); // diagonals are not schematic
  assert.equal(segmentIntersection(P(0, 5), P(10, 5), P(20, 0), P(20, 10)), null); // lines would meet outside the segments
});

const crossingPair = () => [
  { id: 'H', source: 'A', target: 'B', points: [P(0, 50), P(100, 50)] },
  { id: 'V', source: 'C', target: 'D', points: [P(40, 0), P(40, 100)] },
];

test('computeLineJumpers: hop is attached to the horizontal wire of non-connecting edges', () => {
  const { jumpers, throttled, crossings } = computeLineJumpers(crossingPair());
  assert.equal(throttled, false);
  assert.equal(crossings, 1);
  assert.deepEqual(jumpers.get('H'), [{ x: 40, y: 50, orientation: 'h', radius: 6 }]);
  assert.equal(jumpers.has('V'), false);
  // the owner is the horizontal wire regardless of list order
  assert.deepEqual([...computeLineJumpers(crossingPair().reverse()).jumpers.keys()], ['H']);
  assert.equal(computeLineJumpers(crossingPair(), { hopRadius: 9 }).jumpers.get('H')[0].radius, 9);
});

test('computeLineJumpers: edges that share a node never get a hop', () => {
  const [h, v] = crossingPair();
  const result = computeLineJumpers([h, { ...v, source: 'A' }]);
  assert.equal(result.crossings, 0);
  assert.equal(result.jumpers.size, 0);
});

test('computeLineJumpers: handles empty / invalid input', () => {
  assert.equal(computeLineJumpers([]).jumpers.size, 0);
  assert.equal(computeLineJumpers(undefined).throttled, false);
});

test('computeLineJumpers: throttles above maxEdgesForJumpers', () => {
  const many = Array.from({ length: 12 }, (_, i) => (i % 2
    ? { id: `V${i}`, source: `s${i}`, target: `t${i}`, points: [P(10 + i, 0), P(10 + i, 100)] }
    : { id: `H${i}`, source: `s${i}`, target: `t${i}`, points: [P(0, 10 + i), P(100, 10 + i)] }));
  const throttled = computeLineJumpers(many, { maxEdgesForJumpers: 11 });
  assert.equal(throttled.throttled, true);
  assert.equal(throttled.jumpers.size, 0);
  assert.equal(throttled.crossings, 0);
  const allowed = computeLineJumpers(many, { maxEdgesForJumpers: 12 });
  assert.equal(allowed.throttled, false);
  assert.ok(allowed.crossings > 0);
  // the default ceiling is 300 edges
  const big = Array.from({ length: 301 }, (_, i) => ({ id: `E${i}`, points: [P(0, i), P(10, i)] }));
  assert.equal(computeLineJumpers(big).throttled, true);
  assert.equal(computeLineJumpers(big.slice(0, 300)).throttled, false);
});

test('polylineToSvgPathWithJumpers: plain polyline, no hops', () => {
  assert.equal(polylineToSvgPathWithJumpers([P(0, 0), P(10, 0), P(10, 20)]), 'M 0 0 L 10 0 L 10 20');
  assert.equal(polylineToSvgPathWithJumpers([P(0, 0)]), '');
  assert.equal(polylineToSvgPathWithJumpers([]), '');
});

test('polylineToSvgPathWithJumpers: semicircular arc hops, in travel order', () => {
  const { jumpers } = computeLineJumpers(crossingPair());
  const path = polylineToSvgPathWithJumpers([P(0, 50), P(100, 50)], jumpers.get('H'));
  assert.equal(path, 'M 0 50 L 34 50 A 6 6 0 0 1 46 50 L 100 50');
  assert.match(path, /A \d+(\.\d+)? \d+(\.\d+)? 0 0 [01] /);
  // right-to-left travel mirrors the sweep so the hop still bulges the same way
  const back = polylineToSvgPathWithJumpers([P(100, 50), P(0, 50)], jumpers.get('H'));
  assert.equal(back, 'M 100 50 L 46 50 A 6 6 0 0 0 34 50 L 0 50');
  // several hops are emitted in order along the segment
  const two = polylineToSvgPathWithJumpers([P(0, 0), P(100, 0)], [{ x: 70, y: 0, radius: 6 }, { x: 20, y: 0, radius: 6 }]);
  assert.equal((two.match(/A /g) || []).length, 2);
  assert.ok(two.indexOf('14 0') < two.indexOf('64 0'));
  // vertical wires hop sideways
  assert.match(polylineToSvgPathWithJumpers([P(0, 0), P(0, 100)], [{ x: 0, y: 50, orientation: 'v', radius: 6 }]), /A 6 6 0 0 1 0 56/);
});

test('polylineToSvgPathWithJumpers: skips hops that do not fit', () => {
  const nearCorner = polylineToSvgPathWithJumpers([P(0, 0), P(100, 0), P(100, 50)], [{ x: 97, y: 0, radius: 6 }]);
  assert.equal(nearCorner.includes('A '), false);
  const overlapping = polylineToSvgPathWithJumpers([P(0, 0), P(100, 0)], [{ x: 50, y: 0, radius: 6 }, { x: 54, y: 0, radius: 6 }]);
  assert.equal((overlapping.match(/A /g) || []).length, 1);
  const offLine = polylineToSvgPathWithJumpers([P(0, 0), P(100, 0)], [{ x: 50, y: 30, radius: 6 }]);
  assert.equal(offLine.includes('A '), false);
});

test('orthogonalizePolyline / simplifyPolyline / polylineMidpoint', () => {
  const out = orthogonalizePolyline([P(0, 0), P(50, 30), P(100, 30)], 'h');
  assert.ok(axisAligned(out));
  assert.deepEqual(out[0], P(0, 0));
  assert.deepEqual(out[out.length - 1], P(100, 30));
  assert.deepEqual(orthogonalizePolyline([P(0, 0), P(0, 40)]), [P(0, 0), P(0, 40)]);
  assert.deepEqual(simplifyPolyline([P(0, 0), P(5, 0), P(10, 0), P(10, 0), P(10, 8)]), [P(0, 0), P(10, 0), P(10, 8)]);
  assert.deepEqual(polylineMidpoint([P(0, 0), P(100, 0)]), P(50, 0));
  assert.deepEqual(polylineMidpoint([P(0, 0), P(60, 0), P(60, 40)]), P(50, 0));
  assert.deepEqual(polylineMidpoint([]), P(0, 0));
});

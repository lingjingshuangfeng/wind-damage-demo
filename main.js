import * as THREE from "./vendor/three/three.module.js";
import { OrbitControls } from "./vendor/three/addons/controls/OrbitControls.js";
import GUI from "./vendor/lil-gui/lil-gui.esm.js";

let scene;
let camera;
let renderer;
let controls;
let clock;
let gui;
let building;
let pressureGroup;
let flowGroup;
let loadPathGroup;
let riskGroup;
let labelGroup;
let materials;

const container = document.querySelector("#scene");
const speedText = document.querySelector("#speedText");
const directionText = document.querySelector("#directionText");
const stateText = document.querySelector("#stateText");
const resetViewButton = document.querySelector("#resetView");
const loadError = document.querySelector("#loadError");
const infoFields = {
  highZone: document.querySelector("#highZoneText"),
  lowZone: document.querySelector("#lowZoneText"),
  risk: document.querySelector("#riskText"),
  loadPath: document.querySelector("#loadPathText"),
  explanation: document.querySelector("#explanationText"),
};
const flowLines = [];
const pressureMeshes = {};
const loadPathItems = [];
const riskItems = [];
const flexibleMeshes = [];
const structureParts = {};

const params = {
  windSpeed: 18,
  windDirection: 35,
  showStreamlines: true,
  showPressure: true,
  showLoadPath: true,
  reset: () => {
    params.windSpeed = 18;
    params.windDirection = 35;
    params.showStreamlines = true;
    params.showPressure = true;
    params.showLoadPath = true;
    gui?.controllersRecursive?.().forEach((controller) => controller.updateDisplay());
    gui?.updateDisplay?.();
    resetCamera();
    syncVisuals();
  },
};

const stateRules = [
  {
    key: "normal",
    min: 0,
    max: 15,
    label: "正常",
    status: "正常：风作用较弱，结构保持完整",
    riskLevel: 0,
  },
  {
    key: "watch",
    min: 15,
    max: 30,
    label: "关注",
    status: "关注：屋面边缘负压增强，围护连接件上拔力增大",
    riskLevel: 1,
  },
  {
    key: "danger",
    min: 30,
    max: 45,
    label: "危险",
    status: "危险：局部负压峰值较大，围护结构存在破坏风险",
    riskLevel: 2,
  },
  {
    key: "severe",
    min: 45,
    max: 61,
    label: "严重危险",
    status: "严重危险：总上拔力、偏心风压和局部连接失效风险显著增加",
    riskLevel: 3,
  },
];

function getStructureState() {
  return stateRules.find((rule) => params.windSpeed >= rule.min && params.windSpeed < rule.max) || stateRules[0];
}

function directionNameFromVector(vector) {
  const angle = (THREE.MathUtils.radToDeg(Math.atan2(vector.x, vector.z)) + 360) % 360;
  if (angle >= 337.5 || angle < 22.5) return "北侧";
  if (angle < 67.5) return "东北侧";
  if (angle < 112.5) return "东侧";
  if (angle < 157.5) return "东南侧";
  if (angle < 202.5) return "南侧";
  if (angle < 247.5) return "西南侧";
  if (angle < 292.5) return "西侧";
  return "西北侧";
}

class SimpleOrbitControls {
  constructor(cameraRef, domElement) {
    this.camera = cameraRef;
    this.domElement = domElement;
    this.target = new THREE.Vector3(0, 7, 0);
    this.radius = 88;
    this.theta = Math.PI / 4;
    this.phi = 1.05;
    this.minDistance = 34;
    this.maxDistance = 140;
    this.maxPolarAngle = Math.PI * 0.48;
    this.drag = null;
    this.bind();
  }

  bind() {
    this.domElement.addEventListener("contextmenu", (event) => event.preventDefault());
    this.domElement.addEventListener("pointerdown", (event) => {
      this.domElement.setPointerCapture(event.pointerId);
      this.drag = {
        button: event.button,
        x: event.clientX,
        y: event.clientY,
      };
    });
    this.domElement.addEventListener("pointermove", (event) => {
      if (!this.drag) return;
      const dx = event.clientX - this.drag.x;
      const dy = event.clientY - this.drag.y;
      this.drag.x = event.clientX;
      this.drag.y = event.clientY;
      if (this.drag.button === 0) {
        this.theta -= dx * 0.006;
        this.phi = THREE.MathUtils.clamp(this.phi + dy * 0.005, 0.28, this.maxPolarAngle);
      } else {
        const offset = new THREE.Vector3().subVectors(this.camera.position, this.target).normalize();
        const right = new THREE.Vector3().crossVectors(offset, this.camera.up).normalize();
        const up = new THREE.Vector3().crossVectors(right, offset).normalize();
        const scale = this.radius * 0.0018;
        this.target.addScaledVector(right, -dx * scale);
        this.target.addScaledVector(up, dy * scale);
      }
      this.update();
    });
    this.domElement.addEventListener("pointerup", () => {
      this.drag = null;
    });
    this.domElement.addEventListener("wheel", (event) => {
      event.preventDefault();
      this.radius = THREE.MathUtils.clamp(
        this.radius * (1 + Math.sign(event.deltaY) * 0.08),
        this.minDistance,
        this.maxDistance,
      );
      this.update();
    }, { passive: false });
  }

  update() {
    const sinPhi = Math.sin(this.phi);
    this.camera.position.set(
      this.target.x + this.radius * sinPhi * Math.sin(this.theta),
      this.target.y + this.radius * Math.cos(this.phi),
      this.target.z + this.radius * sinPhi * Math.cos(this.theta),
    );
    this.camera.lookAt(this.target);
  }
}

function roofHeight(x, z) {
  const barrel = 7.2 + 4.1 * (1 - Math.pow(z / 18, 2));
  const longitudinalLift = 0.7 * Math.cos((x / 30) * Math.PI * 0.5);
  return Math.max(5.2, barrel + longitudinalLift);
}

function createRoofPatch(xMin, xMax, zMin, zMax, stepsX, stepsZ, material, lift = 0) {
  const geometry = new THREE.BufferGeometry();
  const vertices = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let iz = 0; iz <= stepsZ; iz += 1) {
    const z = THREE.MathUtils.lerp(zMin, zMax, iz / stepsZ);
    for (let ix = 0; ix <= stepsX; ix += 1) {
      const x = THREE.MathUtils.lerp(xMin, xMax, ix / stepsX);
      vertices.push(x, roofHeight(x, z) + lift, z);
      normals.push(0, 1, 0);
      uvs.push(ix / stepsX, iz / stepsZ);
    }
  }

  for (let iz = 0; iz < stepsZ; iz += 1) {
    for (let ix = 0; ix < stepsX; ix += 1) {
      const a = iz * (stepsX + 1) + ix;
      const b = a + 1;
      const c = a + stepsX + 1;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.basePositions = Float32Array.from(geometry.attributes.position.array);
  return mesh;
}

function createEnvironment() {
  const hemi = new THREE.HemisphereLight(0xcdefff, 0x33404a, 1.9);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-30, 52, 28);
  sun.castShadow = true;
  sun.shadow.camera.left = -80;
  sun.shadow.camera.right = 80;
  sun.shadow.camera.top = 80;
  sun.shadow.camera.bottom = -80;
  sun.shadow.mapSize.set(2048, 2048);
  scene.add(sun);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(190, 190),
    new THREE.MeshStandardMaterial({ color: 0x29343a, roughness: 0.9 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const grid = new THREE.GridHelper(180, 36, 0x57717d, 0x344750);
  grid.material.transparent = true;
  grid.material.opacity = 0.28;
  scene.add(grid);
}

function createBuilding() {
  const roof = createRoofPatch(-32, 32, -19, 19, 44, 28, materials.roof);
  roof.name = "大跨曲面屋盖";
  roof.castShadow = true;
  roof.receiveShadow = true;
  building.add(roof);
  structureParts.roof = roof;
  flexibleMeshes.push(roof);

  const glass = createRoofPatch(-23, 23, -3.2, 3.2, 28, 6, materials.glass, 0.08);
  const membraneLeft = createRoofPatch(-30, 30, -17.5, -7, 30, 8, materials.roofMembrane, 0.05);
  const membraneRight = createRoofPatch(-30, 30, 7, 17.5, 30, 8, materials.roofMembrane, 0.05);
  glass.name = "顶部玻璃上拔风险区";
  membraneLeft.name = "膜材边界应力集中区";
  membraneRight.name = "轻型屋面板边缘区";
  building.add(glass, membraneLeft, membraneRight);
  structureParts.glass = glass;
  structureParts.membranes = [membraneLeft, membraneRight];
  flexibleMeshes.push(membraneLeft, membraneRight);

  const base = new THREE.Mesh(new THREE.BoxGeometry(66, 5.4, 40), materials.facade);
  base.position.y = 2.7;
  base.castShadow = true;
  base.receiveShadow = true;
  building.add(base);
  structureParts.base = base;

  const edgeBeamMaterial = new THREE.MeshStandardMaterial({ color: 0x34444d, roughness: 0.55 });
  [
    { pos: [0, 6.2, -20.4], scale: [68, 0.8, 0.9] },
    { pos: [0, 6.2, 20.4], scale: [68, 0.8, 0.9] },
    { pos: [-33.7, 5.8, 0], scale: [0.9, 0.8, 40] },
    { pos: [33.7, 5.8, 0], scale: [0.9, 0.8, 40] },
  ].forEach(({ pos, scale }) => {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(...scale), edgeBeamMaterial);
    beam.position.set(...pos);
    beam.castShadow = true;
    building.add(beam);
  });

  const columnGeometry = new THREE.CylinderGeometry(0.48, 0.58, 7, 18);
  const columnPositions = [];
  for (let x = -28; x <= 28; x += 14) columnPositions.push([x, -18.5], [x, 18.5]);
  for (let z = -10; z <= 10; z += 10) columnPositions.push([-31.5, z], [31.5, z]);
  columnPositions.forEach(([x, z]) => {
    const column = new THREE.Mesh(columnGeometry, materials.column);
    column.position.set(x, 3.5, z);
    column.castShadow = true;
    building.add(column);
  });
}

function createPressurePatch(width, height, material) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.renderOrder = 2;
  pressureGroup.add(mesh);
  return mesh;
}

function createTextSprite(text, color = "#ffd166") {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  canvas.width = 512;
  canvas.height = 128;
  context.fillStyle = "rgba(8, 13, 18, 0.82)";
  context.strokeStyle = color;
  context.lineWidth = 4;
  context.roundRect(8, 12, 496, 88, 14);
  context.fill();
  context.stroke();
  context.font = "700 30px Microsoft YaHei, Arial";
  context.fillStyle = color;
  context.fillText(text, 28, 66);
  context.font = "18px Microsoft YaHei, Arial";
  context.fillStyle = "rgba(237, 244, 247, 0.82)";
  context.fillText("规则驱动风险提示", 28, 92);
  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(16, 4, 1);
  sprite.renderOrder = 4;
  return sprite;
}

function createRiskPatch(width, height, label, minLevel, material = materials.risk) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material.clone());
  const sprite = createTextSprite(label, minLevel >= 3 ? "#ff6f9f" : "#ffd166");
  mesh.renderOrder = 3;
  riskGroup.add(mesh);
  labelGroup.add(sprite);
  const item = { mesh, sprite, label, minLevel, width, height };
  riskItems.push(item);
  return item;
}

function createRiskZones() {
  createRiskPatch(38, 7, "屋面边缘强负压区", 2);
  createRiskPatch(13, 8, "角部涡流吸力区", 2);
  createRiskPatch(13, 8, "角部涡流吸力区", 2);
  createRiskPatch(24, 5.5, "顶部玻璃上拔风险区", 2, materials.highlightGlass);
  createRiskPatch(32, 5, "膜材边界应力集中区", 2);
  createRiskPatch(18, 4, "支座抗拔风险区", 3, materials.severeRisk);
}

function updateRiskZones(time = 0) {
  const state = getStructureState();
  const blink = state.riskLevel >= 3 ? 0.62 + Math.sin(time * 7) * 0.28 : 1;
  const definitions = [
    { u: -21, v: 0, y: 12.6, type: "roof", yaw: Math.PI / 2, labelOffset: 5 },
    { u: -20, v: 18, y: 12.8, type: "roof", yaw: Math.PI / 2, labelOffset: 4 },
    { u: -20, v: -18, y: 12.8, type: "roof", yaw: Math.PI / 2, labelOffset: -4 },
    { u: -5, v: 0, y: 13.4, type: "roof", yaw: Math.PI / 2, labelOffset: 8 },
    { u: -10, v: 15, y: 13.0, type: "roof", yaw: Math.PI / 2, labelOffset: 6 },
    { u: -26, v: 16, y: 3.4, type: "vertical", labelOffset: 3 },
  ];
  const { dir, perp } = windBasis();

  riskItems.forEach((item, index) => {
    const definition = definitions[index];
    const visible = state.riskLevel >= item.minLevel;
    item.mesh.visible = visible;
    item.sprite.visible = visible;
    if (!visible) return;

    if (definition.type === "vertical") {
      placeVerticalPatch(item.mesh, definition.u, definition.v, definition.y, item.width, item.height);
    } else {
      placeRoofPatch(item.mesh, definition.u, definition.v, definition.y, item.width, item.height, definition.yaw);
    }
    item.mesh.material.opacity = (item.minLevel >= 3 ? 0.48 : 0.34 + state.riskLevel * 0.07) * blink;
    const center = dir.clone().multiplyScalar(definition.u).add(perp.clone().multiplyScalar(definition.v + definition.labelOffset));
    item.sprite.position.set(center.x, definition.y + 4.2, center.z);
    item.sprite.material.opacity = blink;
  });
  riskGroup.visible = state.riskLevel >= 2;
  labelGroup.visible = state.riskLevel >= 2;
}

function windBasis() {
  const radians = THREE.MathUtils.degToRad(params.windDirection);
  const source = new THREE.Vector3(Math.sin(radians), 0, Math.cos(radians)).normalize();
  const dir = source.clone().multiplyScalar(-1);
  const perp = new THREE.Vector3(dir.z, 0, -dir.x).normalize();
  return { dir, perp, source };
}

function placeVerticalPatch(mesh, u, v, y, width, height) {
  const { dir, perp } = windBasis();
  const center = dir.clone().multiplyScalar(u).add(perp.clone().multiplyScalar(v));
  mesh.position.set(center.x, y, center.z);
  mesh.scale.set(width / mesh.geometry.parameters.width, height / mesh.geometry.parameters.height, 1);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
}

function placeRoofPatch(mesh, u, v, y, width, depth, yawOffset = 0) {
  const { dir, perp } = windBasis();
  const center = dir.clone().multiplyScalar(u).add(perp.clone().multiplyScalar(v));
  mesh.position.set(center.x, y, center.z);
  mesh.scale.set(width / mesh.geometry.parameters.width, depth / mesh.geometry.parameters.height, 1);
  mesh.rotation.set(-Math.PI / 2.35, 0, Math.atan2(dir.x, dir.z) + yawOffset);
}

function updatePressureZones() {
  const state = getStructureState();
  const suctionScale = 1 + Math.max(0, state.riskLevel - 1) * 0.28;
  placeVerticalPatch(pressureMeshes.highWall, -25, 0, 6.2, 60, 10.4);
  placeVerticalPatch(pressureMeshes.leeWall, 25.5, 0, 5.8, 56, 9);
  pressureMeshes.leeWall.rotateY(Math.PI);
  placeRoofPatch(pressureMeshes.windwardEave, -21, 0, 11.8, 56 * suctionScale, 7.2 * suctionScale, Math.PI / 2);
  placeRoofPatch(pressureMeshes.leewardRoof, 15, 0, 12.2, 46 * suctionScale, 11 * suctionScale, Math.PI / 2);
  placeRoofPatch(pressureMeshes.cornerA, -20, 18, 11.4, 15 * suctionScale, 9 * suctionScale, Math.PI / 2);
  placeRoofPatch(pressureMeshes.cornerB, -20, -18, 11.4, 15 * suctionScale, 9 * suctionScale, Math.PI / 2);
  pressureMeshes.lowPressureOpacity = 0.42;
  materials.lowPressure.opacity = THREE.MathUtils.clamp(0.28 + params.windSpeed / 75, 0.28, 0.72);
  materials.highPressure.opacity = THREE.MathUtils.clamp(0.30 + params.windSpeed / 100, 0.30, 0.62);
  pressureGroup.visible = params.showPressure;
}

function clearGroup(group) {
  while (group.children.length) {
    const child = group.children.pop();
    child.geometry?.dispose?.();
    child.material?.dispose?.();
  }
}

function addLoadArrow(start, end, label, opacity) {
  const direction = new THREE.Vector3().subVectors(end, start);
  const length = direction.length();
  const arrow = new THREE.ArrowHelper(direction.normalize(), start, length, 0xffd166, 2.1, 1.1);
  arrow.line.material.transparent = true;
  arrow.line.material.opacity = opacity;
  arrow.cone.material.transparent = true;
  arrow.cone.material.opacity = opacity;
  arrow.renderOrder = 3;
  loadPathGroup.add(arrow);
  loadPathItems.push(arrow);

  if (label) {
    const sprite = createTextSprite(label, "#ffd166");
    sprite.scale.set(13, 3.3, 1);
    sprite.position.copy(start).lerp(end, 0.52).add(new THREE.Vector3(0, 2.3, 0));
    loadPathGroup.add(sprite);
    loadPathItems.push(sprite);
  }
}

function updateLoadPath() {
  clearGroup(loadPathGroup);
  loadPathItems.length = 0;
  loadPathGroup.visible = params.showLoadPath;
  if (!params.showLoadPath) return;

  const { dir, perp } = windBasis();
  const intensity = THREE.MathUtils.clamp(params.windSpeed / 60, 0.18, 1);
  const opacity = 0.28 + intensity * 0.65;
  const upwindRoof = dir.clone().multiplyScalar(-22);
  const sideA = perp.clone().multiplyScalar(13);
  const sideB = perp.clone().multiplyScalar(-13);

  const cladding = new THREE.Vector3(upwindRoof.x, 13.5, upwindRoof.z);
  const purlin = dir.clone().multiplyScalar(-10).add(sideA).setY(12.2);
  const mainTruss = new THREE.Vector3(0, 10.6, 0);
  const supportA = dir.clone().multiplyScalar(25).add(sideA).setY(5.3);
  const supportB = dir.clone().multiplyScalar(25).add(sideB).setY(5.3);
  const foundationA = supportA.clone().setY(0.7);
  const foundationB = supportB.clone().setY(0.7);

  addLoadArrow(cladding, purlin, "围护结构 → 檩条/次结构", opacity);
  addLoadArrow(purlin, mainTruss, "次结构 → 大跨主结构", opacity);
  addLoadArrow(mainTruss, supportA, "主结构 → 支座", opacity);
  addLoadArrow(mainTruss, supportB, null, opacity);
  addLoadArrow(supportA, foundationA, "支座 → 基础", opacity);
  addLoadArrow(supportB, foundationB, null, opacity);
}

function createFlowLines() {
  const material = new THREE.LineBasicMaterial({
    color: 0x81e0ff,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  [-36, -30, -24, -18, -12, -6, 0, 6, 12, 18, 24, 30, 36].forEach((lane, index) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(34 * 3), 3));
    const line = new THREE.Line(geometry, material.clone());
    line.userData = { lane, offset: index * 6.8, altitude: 5.2 + (index % 4) * 1.2 };
    flowGroup.add(line);
    flowLines.push(line);
  });
}

function sampleFlowPoint(u, lane, altitude) {
  const { dir, perp } = windBasis();
  const obstacle = Math.exp(-Math.pow(u / 22, 2));
  const sideSign = lane === 0 ? 1 : Math.sign(lane);
  const squeezedLane = lane + sideSign * obstacle * Math.max(0, 19 - Math.abs(lane)) * 0.78;
  const roofLift = obstacle * Math.max(0, 20 - Math.abs(lane)) * 0.18;
  const wakeDrop = u > 13 ? Math.exp(-Math.pow((u - 22) / 20, 2)) * 1.6 : 0;
  const world = dir.clone().multiplyScalar(u).add(perp.clone().multiplyScalar(squeezedLane));
  return [world.x, altitude + roofLift - wakeDrop, world.z];
}

function updateFlowLines(delta) {
  flowGroup.visible = params.showStreamlines;
  const speedFactor = 4 + params.windSpeed * 0.42;
  flowLines.forEach((line) => {
    line.userData.offset = (line.userData.offset + delta * speedFactor) % 9;
    const position = line.geometry.attributes.position;
    for (let i = 0; i < position.count; i += 1) {
      position.setXYZ(i, ...sampleFlowPoint(-66 + i * 4.2 + line.userData.offset, line.userData.lane, line.userData.altitude));
    }
    position.needsUpdate = true;
    line.material.opacity = params.windSpeed === 0 ? 0.18 : THREE.MathUtils.clamp(0.32 + params.windSpeed / 75, 0.32, 0.88);
  });
}

function updateStructuralResponse(time) {
  const state = getStructureState();
  const amplitude = state.riskLevel === 0 ? 0.015 : state.riskLevel === 1 ? 0.08 : state.riskLevel === 2 ? 0.18 : 0.34;
  flexibleMeshes.forEach((mesh, meshIndex) => {
    const position = mesh.geometry.attributes.position;
    const base = mesh.userData.basePositions;
    for (let i = 0; i < position.count; i += 1) {
      const x = base[i * 3];
      const y = base[i * 3 + 1];
      const z = base[i * 3 + 2];
      const edgeFactor = THREE.MathUtils.clamp((Math.abs(z) - 5) / 14, 0, 1);
      const wave = Math.sin(time * (5 + state.riskLevel * 1.8) + x * 0.18 + z * 0.28 + meshIndex);
      position.setY(i, y + wave * amplitude * edgeFactor);
    }
    position.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  });

  building.rotation.z = state.riskLevel >= 3 ? Math.sin(time * 9) * 0.08 : 0;
}

function currentWindSummary() {
  const { source } = windBasis();
  const highSide = directionNameFromVector(source);
  const lowSide = directionNameFromVector(source.clone().multiplyScalar(-1));
  return {
    highSide,
    lowSide,
    strongSuction: `${highSide}屋面边缘、角部檐口与${lowSide}背风屋面`,
    loadPath: `${highSide}围护结构 → 檩条/次结构 → 大跨屋盖主结构 → 支承柱/支座 → 基础`,
  };
}

function updateStatus() {
  const state = getStructureState();
  const summary = currentWindSummary();
  const riskText =
    state.riskLevel === 0 ? "暂无突出风险，维持基础风压展示" :
    state.riskLevel === 1 ? "屋面边缘、角部檐口、围护连接件" :
    state.riskLevel === 2 ? "屋面边缘强负压区、角部涡流区、顶部玻璃、膜材边界" :
    "屋面边缘、角部、玻璃采光带、膜材边界、支座抗拔区";
  speedText.textContent = `${params.windSpeed.toFixed(1)} m/s`;
  directionText.textContent = `${Math.round(params.windDirection)}°`;
  stateText.textContent = state.status;
  if (infoFields.highZone) infoFields.highZone.textContent = `${summary.highSide}迎风立面正压区`;
  if (infoFields.lowZone) infoFields.lowZone.textContent = summary.strongSuction;
  if (infoFields.risk) infoFields.risk.textContent = riskText;
  if (infoFields.loadPath) infoFields.loadPath.textContent = params.showLoadPath ? summary.loadPath : "传力路径当前隐藏";
  if (infoFields.explanation) {
    infoFields.explanation.textContent = `当前风向下，${summary.highSide}迎风面形成正压，${summary.strongSuction}出现负压吸力，围护连接件承受上拔作用。随着风速增大，局部连接失效风险上升。`;
  }
}

function syncVisuals() {
  updatePressureZones();
  updateLoadPath();
  updateRiskZones(clock?.elapsedTime || 0);
  updateStatus();
}

function exposeDemoApi() {
  window.windDemo = {
    setWind({ speed = params.windSpeed, direction = params.windDirection } = {}) {
      params.windSpeed = THREE.MathUtils.clamp(Number(speed), 0, 60);
      params.windDirection = (Number(direction) % 360 + 360) % 360;
      gui?.controllersRecursive?.().forEach((controller) => controller.updateDisplay());
      gui?.updateDisplay?.();
      syncVisuals();
    },
    getState() {
      const state = getStructureState();
      const summary = currentWindSummary();
      return {
        windSpeed: params.windSpeed,
        windDirection: params.windDirection,
        state: state.key,
        status: state.status,
        highPressureSide: summary.highSide,
        lowPressureSide: summary.lowSide,
        loadPathVisible: params.showLoadPath,
      };
    },
    triggerDamagePreview(partName) {
      console.info("第三阶段破坏动画预留接口", {
        partName,
        windSpeed: params.windSpeed,
        windDirection: params.windDirection,
        state: getStructureState().key,
      });
    },
  };
}

function resetCamera() {
  if (controls instanceof SimpleOrbitControls) {
    controls.radius = 88;
    controls.theta = Math.PI / 4;
    controls.phi = 1.05;
    controls.target.set(0, 7, 0);
    controls.update();
    return;
  }
  camera.position.set(62, 38, 62);
  controls.target.set(0, 7, 0);
  controls.update();
}

function createFallbackGui() {
  const panel = document.createElement("section");
  panel.className = "fallback-gui";
  panel.innerHTML = `
    <h2>风参数控制</h2>
    <label><span>风速 m/s</span><output data-output="windSpeed"></output><input data-key="windSpeed" type="range" min="0" max="60" step="0.5"></label>
    <label><span>风向 °</span><output data-output="windDirection"></output><input data-key="windDirection" type="range" min="0" max="360" step="1"></label>
    <label class="check-row"><input data-key="showStreamlines" type="checkbox"><span>显示风流线</span></label>
    <label class="check-row"><input data-key="showPressure" type="checkbox"><span>显示压力区</span></label>
    <label class="check-row"><input data-key="showLoadPath" type="checkbox"><span>显示传力路径</span></label>
    <button type="button" data-reset>重置参数</button>
  `;
  document.querySelector(".viewport-panel").appendChild(panel);

  const updateDisplay = () => {
    panel.querySelector('[data-key="windSpeed"]').value = params.windSpeed;
    panel.querySelector('[data-output="windSpeed"]').textContent = params.windSpeed.toFixed(1);
    panel.querySelector('[data-key="windDirection"]').value = params.windDirection;
    panel.querySelector('[data-output="windDirection"]').textContent = Math.round(params.windDirection);
    panel.querySelector('[data-key="showStreamlines"]').checked = params.showStreamlines;
    panel.querySelector('[data-key="showPressure"]').checked = params.showPressure;
    panel.querySelector('[data-key="showLoadPath"]').checked = params.showLoadPath;
  };

  panel.querySelectorAll("input[data-key]").forEach((input) => {
    input.addEventListener("input", () => {
      params[input.dataset.key] = input.type === "checkbox" ? input.checked : Number(input.value);
      updateDisplay();
      syncVisuals();
    });
  });
  panel.querySelector("[data-reset]").addEventListener("click", params.reset);
  updateDisplay();
  return { updateDisplay };
}

function createGui(GUIClass) {
  if (!GUIClass) return createFallbackGui();
  const guiInstance = new GUIClass({ title: "风参数控制" });
  guiInstance.add(params, "windSpeed", 0, 60, 0.5).name("风速 m/s").onChange(syncVisuals);
  guiInstance.add(params, "windDirection", 0, 360, 1).name("风向 °").onChange(syncVisuals);
  guiInstance.add(params, "showStreamlines").name("显示风流线").onChange(syncVisuals);
  guiInstance.add(params, "showPressure").name("显示压力区").onChange(syncVisuals);
  guiInstance.add(params, "showLoadPath").name("显示传力路径").onChange(syncVisuals);
  guiInstance.add(params, "reset").name("重置参数");
  return guiInstance;
}

function resize() {
  const { clientWidth, clientHeight } = container;
  camera.aspect = clientWidth / clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(clientWidth, clientHeight);
}

function animate() {
  const delta = clock.getDelta();
  const time = clock.elapsedTime;
  updateFlowLines(delta);
  updateStructuralResponse(time);
  updateRiskZones(time);
  controls?.update?.();
  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}

function bootstrap() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101820);
  scene.fog = new THREE.Fog(0x101820, 85, 185);
  camera = new THREE.PerspectiveCamera(46, 1, 0.1, 500);
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);
  try {
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 34;
    controls.maxDistance = 140;
    controls.maxPolarAngle = Math.PI * 0.48;
  } catch (error) {
    console.warn("OrbitControls 加载失败，已启用内置视角控制。", error);
    controls = new SimpleOrbitControls(camera, renderer.domElement);
  }
  clock = new THREE.Clock();
  building = new THREE.Group();
  pressureGroup = new THREE.Group();
  flowGroup = new THREE.Group();
  loadPathGroup = new THREE.Group();
  riskGroup = new THREE.Group();
  labelGroup = new THREE.Group();
  scene.add(building, pressureGroup, flowGroup, loadPathGroup, riskGroup, labelGroup);

  materials = {
    roof: new THREE.MeshStandardMaterial({ color: 0xc8d7dd, roughness: 0.62, metalness: 0.08, side: THREE.DoubleSide }),
    roofMembrane: new THREE.MeshStandardMaterial({ color: 0xa9b9bf, roughness: 0.72, metalness: 0.04, side: THREE.DoubleSide }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x8bd3ee, roughness: 0.12, transparent: true, opacity: 0.52, side: THREE.DoubleSide }),
    facade: new THREE.MeshStandardMaterial({ color: 0x596b73, roughness: 0.76, metalness: 0.04 }),
    column: new THREE.MeshStandardMaterial({ color: 0xdce6e9, roughness: 0.44, metalness: 0.18 }),
    highPressure: new THREE.MeshBasicMaterial({ color: 0xff5d49, transparent: true, opacity: 0.44, depthWrite: false, side: THREE.DoubleSide }),
    lowPressure: new THREE.MeshBasicMaterial({ color: 0x2c8cff, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide }),
    risk: new THREE.MeshBasicMaterial({ color: 0xffc247, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }),
    severeRisk: new THREE.MeshBasicMaterial({ color: 0xff2f6d, transparent: true, opacity: 0.48, depthWrite: false, side: THREE.DoubleSide }),
    loadPath: new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.78, depthWrite: false }),
    highlightGlass: new THREE.MeshBasicMaterial({ color: 0x9fe8ff, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide }),
  };

  createEnvironment();
  createBuilding();
  Object.assign(pressureMeshes, {
    highWall: createPressurePatch(58, 10, materials.highPressure),
    leeWall: createPressurePatch(58, 8.5, materials.lowPressure),
    windwardEave: createPressurePatch(52, 7, materials.lowPressure),
    leewardRoof: createPressurePatch(44, 10, materials.lowPressure),
    cornerA: createPressurePatch(13, 8, materials.lowPressure),
    cornerB: createPressurePatch(13, 8, materials.lowPressure),
  });
  createRiskZones();
  createFlowLines();

  try {
    gui = createGui(GUI);
  } catch (error) {
    console.warn("lil-gui 加载失败，已启用内置控制面板。", error);
    gui = createGui();
  }

  if (loadError) loadError.hidden = true;
  resetCamera();
  exposeDemoApi();
  syncVisuals();
  resize();
  animate();
}

resetViewButton.addEventListener("click", () => controls && resetCamera());
window.addEventListener("resize", () => renderer && resize());
bootstrap();

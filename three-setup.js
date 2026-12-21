import * as THREE from './vendor/three/build/three.module.js?v=r-b0a25d54aa7aaecd';
import { SVGLoader } from './vendor/three/examples/jsm/loaders/SVGLoader.js?v=r-b0a25d54aa7aaecd';
import { OBJExporter } from './vendor/three/examples/jsm/exporters/OBJExporter.js?v=r-b0a25d54aa7aaecd';
import * as BufferGeometryUtils from './vendor/three/examples/jsm/utils/BufferGeometryUtils.js?v=r-b0a25d54aa7aaecd';

window.THREE = THREE;
window.SVGLoader = SVGLoader;
window.OBJExporter = OBJExporter;
window.BufferGeometryUtils = BufferGeometryUtils;

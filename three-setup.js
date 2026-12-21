import * as THREE from './vendor/three/build/three.module.js?v=r-f6cbba2b6b602eb9';
import { SVGLoader } from './vendor/three/examples/jsm/loaders/SVGLoader.js?v=r-f6cbba2b6b602eb9';
import { OBJExporter } from './vendor/three/examples/jsm/exporters/OBJExporter.js?v=r-f6cbba2b6b602eb9';
import * as BufferGeometryUtils from './vendor/three/examples/jsm/utils/BufferGeometryUtils.js?v=r-f6cbba2b6b602eb9';

window.THREE = THREE;
window.SVGLoader = SVGLoader;
window.OBJExporter = OBJExporter;
window.BufferGeometryUtils = BufferGeometryUtils;

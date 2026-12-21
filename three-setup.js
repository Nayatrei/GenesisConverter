import * as THREE from './vendor/three/build/three.module.js?v=r-baeebed74cd3f7a4';
import { SVGLoader } from './vendor/three/examples/jsm/loaders/SVGLoader.js?v=r-baeebed74cd3f7a4';
import { OBJExporter } from './vendor/three/examples/jsm/exporters/OBJExporter.js?v=r-baeebed74cd3f7a4';
import * as BufferGeometryUtils from './vendor/three/examples/jsm/utils/BufferGeometryUtils.js?v=r-baeebed74cd3f7a4';

window.THREE = THREE;
window.SVGLoader = SVGLoader;
window.OBJExporter = OBJExporter;
window.BufferGeometryUtils = BufferGeometryUtils;

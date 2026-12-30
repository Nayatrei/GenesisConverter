import * as THREE from './vendor/three/build/three.module.js?v=r-ac19e77e4db35e6f';
import { SVGLoader } from './vendor/three/examples/jsm/loaders/SVGLoader.js?v=r-ac19e77e4db35e6f';
import { OBJExporter } from './vendor/three/examples/jsm/exporters/OBJExporter.js?v=r-ac19e77e4db35e6f';
import * as BufferGeometryUtils from './vendor/three/examples/jsm/utils/BufferGeometryUtils.js?v=r-ac19e77e4db35e6f';

window.THREE = THREE;
window.SVGLoader = SVGLoader;
window.OBJExporter = OBJExporter;
window.BufferGeometryUtils = BufferGeometryUtils;

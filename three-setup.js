import * as THREE from './vendor/three/build/three.module.js?v=r-563b2ec774fd0b80';
import { SVGLoader } from './vendor/three/examples/jsm/loaders/SVGLoader.js?v=r-563b2ec774fd0b80';
import { OBJExporter } from './vendor/three/examples/jsm/exporters/OBJExporter.js?v=r-563b2ec774fd0b80';
import * as BufferGeometryUtils from './vendor/three/examples/jsm/utils/BufferGeometryUtils.js?v=r-563b2ec774fd0b80';

window.THREE = THREE;
window.SVGLoader = SVGLoader;
window.OBJExporter = OBJExporter;
window.BufferGeometryUtils = BufferGeometryUtils;

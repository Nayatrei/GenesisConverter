import * as THREE from './vendor/three/build/three.module.js?v=r-fa9d0231804e8f7f';
import { SVGLoader } from './vendor/three/examples/jsm/loaders/SVGLoader.js?v=r-fa9d0231804e8f7f';
import { OBJExporter } from './vendor/three/examples/jsm/exporters/OBJExporter.js?v=r-fa9d0231804e8f7f';
import * as BufferGeometryUtils from './vendor/three/examples/jsm/utils/BufferGeometryUtils.js?v=r-fa9d0231804e8f7f';

window.THREE = THREE;
window.SVGLoader = SVGLoader;
window.OBJExporter = OBJExporter;
window.BufferGeometryUtils = BufferGeometryUtils;

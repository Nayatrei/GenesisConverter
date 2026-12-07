import * as THREE from './vendor/three/build/three.module.js?v=r-fe78dd4d8d928fe1';
import { SVGLoader } from './vendor/three/examples/jsm/loaders/SVGLoader.js?v=r-fe78dd4d8d928fe1';
import { OBJExporter } from './vendor/three/examples/jsm/exporters/OBJExporter.js?v=r-fe78dd4d8d928fe1';
import * as BufferGeometryUtils from './vendor/three/examples/jsm/utils/BufferGeometryUtils.js?v=r-fe78dd4d8d928fe1';

window.THREE = THREE;
window.SVGLoader = SVGLoader;
window.OBJExporter = OBJExporter;
window.BufferGeometryUtils = BufferGeometryUtils;

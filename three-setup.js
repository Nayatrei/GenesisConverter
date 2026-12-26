import * as THREE from './vendor/three/build/three.module.js?v=r-14bc2f09ca369715';
import { SVGLoader } from './vendor/three/examples/jsm/loaders/SVGLoader.js?v=r-14bc2f09ca369715';
import { OBJExporter } from './vendor/three/examples/jsm/exporters/OBJExporter.js?v=r-14bc2f09ca369715';
import * as BufferGeometryUtils from './vendor/three/examples/jsm/utils/BufferGeometryUtils.js?v=r-14bc2f09ca369715';

window.THREE = THREE;
window.SVGLoader = SVGLoader;
window.OBJExporter = OBJExporter;
window.BufferGeometryUtils = BufferGeometryUtils;

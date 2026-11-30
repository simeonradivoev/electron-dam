import {
  DynamicDrawUsage,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Object3D,
  OctahedronGeometry,
  Quaternion,
  Vector3,
} from 'threepipe/lib/index';

const maxBoneWidth = 0.05;
// Longer ones mostly lead to the origin or to IK targets
const maxBoneLength = 1.2;
const helperWidth = 0.008;

/** Bones that connect a joint to its parent, drawn as they are in 3D editors. */
export default class SkeletonView {
  readonly mesh: InstancedMesh;

  private readonly pairs: [Object3D, Object3D][] = [];

  private readonly start = new Vector3();

  private readonly end = new Vector3();

  private readonly direction = new Vector3();

  private readonly scale = new Vector3();

  private readonly rotation = new Quaternion();

  private readonly matrix = new Matrix4();

  constructor(joints: Object3D[], color: string, overlay: boolean) {
    const known = new Set(joints);
    joints.forEach((joint) => {
      if (joint.parent && known.has(joint.parent)) {
        this.pairs.push([joint.parent, joint]);
      }
    });

    // Goes from 0 to 1 on Y, and is thickest near the start
    const geometry = new OctahedronGeometry(1).scale(1, 0.5, 1).translate(0, 0.5, 0);
    const position = geometry.getAttribute('position');
    for (let i = 0; i < position.count; i += 1) {
      if (Math.abs(position.getY(i) - 0.5) < 0.01) {
        position.setY(i, 0.15);
      }
    }
    geometry.computeVertexNormals();

    const material = new MeshStandardMaterial({
      color,
      roughness: 0.6,
      flatShading: true,
      // Otherwise the bones would be hidden by the skin
      depthTest: !overlay,
      depthWrite: !overlay,
      transparent: overlay,
    });
    this.mesh = new InstancedMesh(geometry, material, Math.max(1, this.pairs.length));
    this.mesh.count = this.pairs.length;
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = overlay ? 10 : 0;
    // The bones move all the time
    this.mesh.userData.bboxVisible = false;
  }

  get isEmpty() {
    return this.pairs.length <= 0;
  }

  /** Needs up to date world matrices. */
  update() {
    this.pairs.forEach(([parent, child], i) => {
      this.start.setFromMatrixPosition(parent.matrixWorld);
      this.end.setFromMatrixPosition(child.matrixWorld);
      this.direction.subVectors(this.end, this.start);
      const length = this.direction.length();
      if (length < 1e-6) {
        this.matrix.makeScale(0, 0, 0);
      } else {
        this.rotation.setFromUnitVectors(Object3D.DEFAULT_UP, this.direction.divideScalar(length));
        const width = length > maxBoneLength ? helperWidth : Math.min(length * 0.12, maxBoneWidth);
        this.matrix.compose(this.start, this.rotation, this.scale.set(width, length, width));
      }
      this.mesh.setMatrixAt(i, this.matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

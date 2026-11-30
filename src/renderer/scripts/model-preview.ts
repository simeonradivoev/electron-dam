import {
  AnimationAction,
  AnimationClip,
  AnimationMixer,
  Box3,
  Box3B,
  Color,
  GridHelper,
  Group,
  Mesh,
  Object3D,
  SkinnedMesh,
  Vector3,
} from 'threepipe/lib/index';
import { upAxisKey } from './fbx-loader';
import SkeletonView from './skeleton-view';

// Same size that threepipe scales objects to, which its default camera is placed for
const viewRadius = 2;
const gridCell = 0.5;
const gridSize = 12;
// Poses looked at to find how much room an animation needs
const boundsSamples = 24;
// Travel of an animation, relative to its size, from which it's followed
const minTravel = 0.25;

/** Exporters write clips for things that don't move, those only hold a pose. */
function isStill(clip: AnimationClip) {
  return (
    clip.duration <= 0 ||
    clip.tracks.every((track) => {
      const size = track.getValueSize();
      return track.values.every((v, i) => Math.abs(v - track.values[i % size]) < 1e-4);
    })
  );
}

function getClips(model: Object3D) {
  const clips = new Set<AnimationClip>();
  model.traverse((o) => o.animations?.forEach((c) => c.tracks.length > 0 && clips.add(c)));
  return [...clips].map((clip, index) => ({
    clip,
    name: clip.name || `Animation ${index + 1}`,
    still: isStill(clip),
  }));
}

export type ModelClip = ReturnType<typeof getClips>[number];

/**
 * A model placed in view, with the animations it has. Files that hold just an animation have no
 * meshes, their skeleton is shown instead.
 */
export class ModelPreview {
  /** What to add to the scene. */
  readonly stage = new Group();

  readonly clips: ModelClip[];

  readonly hasMeshes: boolean;

  readonly hasSkeleton: boolean;

  /** Move along with animations that travel, so that they stay in view. */
  follow = true;

  private readonly placed = new Group();

  private readonly oriented = new Group();

  private readonly joints: Object3D[] = [];

  private readonly rigidMeshes: Mesh[] = [];

  private readonly skinnedMeshes: SkinnedMesh[] = [];

  private readonly mixer: AnimationMixer;

  private readonly skeleton: SkeletonView;

  private readonly grid?: GridHelper;

  private action?: AnimationAction;

  private current = 0;

  private readonly offset = new Vector3();

  /** Travel from the start to the end of the clip, in units of the model. */
  private readonly travel = new Vector3();

  constructor(
    private readonly model: Object3D,
    { skeletonColor, gridColor }: { skeletonColor: string; gridColor: string },
  ) {
    this.clips = getClips(model);
    model.traverse((o) => {
      const mesh = o as Mesh;
      if ((o as SkinnedMesh).isSkinnedMesh) {
        this.skinnedMeshes.push(o as SkinnedMesh);
      } else if (mesh.geometry?.getAttribute('position')?.count) {
        this.rigidMeshes.push(mesh);
      }
    });
    this.hasMeshes = this.skinnedMeshes.length + this.rigidMeshes.length > 0;
    model.traverse((o) => 'isBone' in o && this.joints.push(o));
    // Bones are just nodes in glTF files without a skin, and in some motion capture files
    if (this.joints.length <= 0 && !this.hasMeshes) {
      model.traverse((o) => {
        if (o !== model && !('isCamera' in o) && !('isLight' in o)) {
          this.joints.push(o);
        }
      });
    }

    const up = model.userData[upAxisKey] as [number, number, number] | undefined;
    if (up) {
      this.oriented.quaternion.setFromUnitVectors(new Vector3(...up), Object3D.DEFAULT_UP);
    }
    this.oriented.add(model);
    this.placed.add(this.oriented);
    this.stage.add(this.placed);

    this.skeleton = new SkeletonView(this.joints, skeletonColor, this.hasMeshes);
    this.hasSkeleton = !this.skeleton.isEmpty;
    this.skeleton.mesh.visible = !this.hasMeshes;
    this.stage.add(this.skeleton.mesh);

    this.mixer = new AnimationMixer(model);
    if (this.clips.length > 0) {
      // Culling uses the bounds of the rest pose
      this.skinnedMeshes.forEach((mesh) => {
        mesh.frustumCulled = false;
      });
    }

    const first = this.clips.findIndex((c) => !c.still);
    const bounds = this.setClip(first >= 0 ? first : this.clips.length - 1);
    const center = bounds.getCenter(new Vector3());
    const radius = bounds.getSize(new Vector3()).length() / 2;
    const scale = Number.isFinite(radius) && radius > 1e-6 ? viewRadius / radius : 1;
    this.placed.scale.setScalar(scale);
    if (Number.isFinite(center.lengthSq())) {
      this.offset.copy(center).multiplyScalar(-scale);
    }

    // Shows how the animation moves over the ground
    // It's also why the camera doesn't clip poses, as it only knows the bounds of the first one
    if (this.clips.length > 0 || this.hasSkeleton) {
      const color = new Color(gridColor);
      this.grid = new GridHelper(gridSize, gridSize / gridCell, color, color);
      if (Number.isFinite(bounds.min.y)) {
        this.grid.position.y = bounds.min.y * scale + this.offset.y;
      }
      this.stage.add(this.grid);
    }
    this.apply();
  }

  get duration() {
    return this.action?.getClip().duration ?? 0;
  }

  get time() {
    return this.current;
  }

  get clip() {
    return this.clips.findIndex((c) => c.clip === this.action?.getClip());
  }

  /** Whether there is something to follow. */
  get travels() {
    return this.travel.lengthSq() > 0;
  }

  get showSkeleton() {
    return this.skeleton.mesh.visible;
  }

  set showSkeleton(value: boolean) {
    this.skeleton.mesh.visible = value;
    this.apply();
  }

  /**
   * Switches to a clip, or to the rest pose with a negative index.
   * @returns the room it needs, in units of the model
   */
  setClip(index: number): Box3 {
    this.mixer.stopAllAction();
    this.action = this.clips[index] && this.mixer.clipAction(this.clips[index].clip);
    this.action?.reset().play();
    this.current = 0;
    const bounds = this.measure();
    this.apply();
    return bounds;
  }

  seek(time: number) {
    this.current = Math.min(Math.max(time, 0), this.duration);
    this.apply();
  }

  /**
   * @param delta seconds
   * @returns false when the end was reached
   */
  advance(delta: number, loop: boolean) {
    const next = this.current + delta;
    const ended = next >= this.duration;
    this.seek(ended && loop && this.duration > 0 ? next % this.duration : next);
    return loop || !ended;
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    this.stage.removeFromParent();
    // Their bone textures aren't disposed with the meshes
    this.skinnedMeshes.forEach((mesh) => mesh.skeleton.dispose());
    this.skeleton.mesh.dispose();
    this.skeleton.mesh.geometry.dispose();
    this.grid?.dispose();
  }

  private pose(time: number) {
    if (this.action) {
      this.action.time = time;
      this.action.paused = false;
      this.action.enabled = true;
      // No time passes, so that it isn't wrapped to the start when at the end
      this.mixer.update(0);
    }
  }

  private apply() {
    this.pose(this.current);

    const moved = new Vector3();
    if (this.follow && this.duration > 0) {
      moved.copy(this.travel).multiplyScalar((this.placed.scale.x * this.current) / this.duration);
    }
    this.placed.position.copy(this.offset).sub(moved);
    if (this.grid) {
      // Looks endless, as it's only moved inside of a cell
      this.grid.position.x = -moved.x % gridCell;
      this.grid.position.z = -moved.z % gridCell;
    }

    if (this.skeleton.mesh.visible) {
      this.placed.updateMatrixWorld(true);
      this.skeleton.update();
    }
  }

  private getJointBounds(target: Box3) {
    const point = new Vector3();
    target.makeEmpty();
    this.joints.forEach((j) => target.expandByPoint(point.setFromMatrixPosition(j.matrixWorld)));
    return target;
  }

  private getCentroid() {
    const point = new Vector3();
    const sum = new Vector3();
    this.joints.forEach((j) => sum.add(point.setFromMatrixPosition(j.matrixWorld)));
    return this.joints.length > 0 ? sum.divideScalar(this.joints.length) : sum;
  }

  /** Finds how far the clip travels, and the room it needs without that. */
  private measure() {
    const { position, scale } = this.placed;
    const lastPosition = position.clone();
    const lastScale = scale.clone();
    position.set(0, 0, 0);
    scale.set(1, 1, 1);

    const poseAt = (time: number) => {
      this.pose(time);
      this.placed.updateMatrixWorld(true);
    };

    poseAt(0);
    const bounds = new Box3B();
    if (this.hasMeshes) {
      bounds.expandByObject(this.oriented, true, true);
    } else {
      this.getJointBounds(bounds);
    }

    this.travel.set(0, 0, 0);
    const { duration } = this;
    if (duration > 0) {
      // Skin around the bones. Finding it for every pose would be slow
      const jointBounds = this.getJointBounds(new Box3());
      const skinMin = new Vector3();
      const skinMax = new Vector3();
      if (this.skinnedMeshes.length > 0 && !jointBounds.isEmpty()) {
        skinMin.subVectors(bounds.min, jointBounds.min).clampScalar(-Infinity, 0);
        skinMax.subVectors(bounds.max, jointBounds.max).clampScalar(0, Infinity);
      }

      if (this.joints.length > 0) {
        const from = this.getCentroid();
        poseAt(duration);
        this.travel.subVectors(this.getCentroid(), from).setY(0);
        if (this.travel.length() < bounds.getSize(new Vector3()).length() * minTravel) {
          this.travel.set(0, 0, 0);
        }
      }

      const moved = new Vector3();
      const box = new Box3();
      for (let i = 0; i <= boundsSamples; i += 1) {
        poseAt((duration * i) / boundsSamples);
        this.getJointBounds(box);
        if (!box.isEmpty()) {
          box.min.add(skinMin);
          box.max.add(skinMax);
        }
        this.rigidMeshes.forEach((mesh) => {
          if (!mesh.geometry.boundingBox) {
            mesh.geometry.computeBoundingBox();
          }
          box.union(mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld));
        });
        if (!box.isEmpty()) {
          bounds.union(box.translate(moved.copy(this.travel).multiplyScalar(-i / boundsSamples)));
        }
      }
    }

    position.copy(lastPosition);
    scale.copy(lastScale);
    return bounds;
  }
}

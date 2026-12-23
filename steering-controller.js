/**
 * Public entry point for Sovereign VR's reusable, dependency-free tilt steering controller.
 *
 * @example
 * import SteeringController from './steering-controller.js';
 * const steering = new SteeringController();
 * steering.onSteer((value) => car.setSteeringAngle(value * MAX_STEERING_ANGLE));
 * await steering.init({ sensitivity: 1, axis: 'x' });
 */
export { default, SteeringController } from './modules/sandbox-motion.js';

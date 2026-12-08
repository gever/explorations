from ursina import *
from ursina.shaders import lit_with_shadows_shader
import random

app = Ursina()
Entity.default_shader = lit_with_shadows_shader

# 1. Create the ground
ground = Entity(model='plane', scale=50, color=color.dark_gray, texture='white_cube', texture_scale=(50, 50), collider='mesh')

# 2. Create the player "car" with a box collider
start_position = Vec3(0, 0.4, 0)
start_rotation = Vec3(0, 0, 0)
player = Entity(model='cube', color=color.azure, scale=(1.5, 0.8, 2.5), position=start_position, rotation=start_rotation, collider='box')

gravity = 25
velocity_y = 0
fall_limit = -20

# 3. Spawn 10 collectible items randomly
items = []
for _ in range(10):
    coin = Entity(
        model='sphere',
        color=color.gold,
        scale=0.8,
        position=(random.uniform(-20, 20), 0.5, random.uniform(-20, 20)),
        collider='sphere'
    )
    items.append(coin)

score = 0
score_text = Text(text=f'Score: {score}', position=(-0.85, 0.45), scale=2)

# 4. Add directional light with shadows
sun = DirectionalLight(shadows=True, shadow_map_resolution=(2048, 2048))
sun.look_at(Vec3(1, -1, 1))

# Position camera behind and above the car
camera.parent = player
camera.position = (0, 8, -18)
camera.rotation_x = 20

def respawn_player():
    global velocity_y
    player.position = Vec3(start_position)
    player.rotation = Vec3(start_rotation)
    velocity_y = 0

def update():
    global score, velocity_y
    speed = 10 * time.dt
    turn_speed = 100 * time.dt

    # Driving controls (WASD or Arrow keys)
    if held_keys['w'] or held_keys['up arrow']:
        player.position += player.forward * speed
    if held_keys['s'] or held_keys['down arrow']:
        player.position -= player.forward * speed
    if held_keys['a'] or held_keys['left arrow']:
        player.rotation_y -= turn_speed
    if held_keys['d'] or held_keys['right arrow']:
        player.rotation_y += turn_speed

    # Gravity and ground check
    ground_ray = raycast(player.position, Vec3(0, -1, 0), distance=0.45, traverse_target=ground)
    if ground_ray.hit and velocity_y <= 0:
        player.y = ground_ray.world_point.y + player.scale_y / 2
        velocity_y = 0
    else:
        velocity_y -= gravity * time.dt
        player.y += velocity_y * time.dt

    # Respawn if player falls below the world
    if player.y < fall_limit:
        respawn_player()

    # Check for item pickups
    for item in items[:]:
        item.rotation_y += 100 * time.dt  # Spin the item
        if player.intersects(item).hit:
            items.remove(item)
            destroy(item)
            score += 1
            score_text.text = f'Score: {score}'

app.run()

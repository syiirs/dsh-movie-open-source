import vapoursynth as vs
from vsmlrt import Backend, RIFE, RIFEModel

core = vs.core
source = video_in
width, height = source.width, source.height
rgb = core.resize.Bicubic(source, format=vs.RGBS, matrix_in_s="709")
right = (-width) % 64
bottom = (-height) % 64
if right or bottom:
    rgb = core.std.AddBorders(rgb, right=right, bottom=bottom, color=[0, 0, 0])
interpolated = RIFE(rgb, multi=2, scale=0.5, model=RIFEModel.v4_6, backend=Backend.ORT_DML)
if right or bottom:
    interpolated = core.std.Crop(interpolated, right=right, bottom=bottom)
core.resize.Bicubic(interpolated, format=vs.YUV420P8, matrix_s="709").set_output()

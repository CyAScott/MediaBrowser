namespace MediaBrowser.Users;

[ApiController, Route("api/[controller]")]
public class UsersController(UserConfig userConfig, MediaDbContext context) : ControllerBase
{
    [HttpPost("login"), AllowAnonymous]
    public async Task<ActionResult<UserReadModel>> Login([FromBody] UserLoginRequest request)
    {
        var username = request.Username.ToLowerInvariant();
        var user = await context.Users.FirstOrDefaultAsync(u => u.Username == username);
        if (user == null || !BCrypt.Net.BCrypt.Verify(request.Password, user.PasswordHash))
        {
            return Unauthorized();
        }

        Login(user);

        return user.ToReadModel();
    }

    void Login(UserEntity user)
    {
        var (tokenString, expires) = userConfig.GetJwt(user.Id, user.Username);

        Response.Cookies.Append(JwtCookieMiddleware.CookieName, tokenString, new()
        {
            HttpOnly = false,
            Expires = expires,
            Secure = userConfig.UseSecureCookies,
            Domain = userConfig.CookieDomain,
            SameSite = SameSiteMode.Strict
        });
    }

    [HttpPost("logout")]
    public ActionResult Logout()
    {
        Response.Cookies.Append(JwtCookieMiddleware.CookieName, "logout", new()
        {
            HttpOnly = false,
            Expires = DateTime.UtcNow.AddDays(-1),
            Secure = userConfig.UseSecureCookies,
            Domain = userConfig.CookieDomain,
            SameSite = SameSiteMode.Strict
        });
        return Ok();
    }

    [HttpGet("me")]
    public async Task<ActionResult<UserReadModel>> Me()
    {
        var user = await context.Users.SingleAsync(u => u.Username == User.Identity!.Name);

        return user.ToReadModel();
    }

    [HttpPost("register")]
    public async Task<ActionResult<UserReadModel>> Register([FromBody] UserRegisterRequest request)
    {
        var username = request.Username.ToLowerInvariant();
        if (await context.Users.AnyAsync(u => u.Username == username))
        {
            return StatusCode(StatusCodes.Status409Conflict);
        }

        var user = new UserEntity
        {
            Id = Guid.CreateVersion7(),
            Username = username,
            PasswordHash = BCrypt.Net.BCrypt.HashPassword(request.Password)
        };

        context.Users.Add(user);
        await context.SaveChangesAsync();

        Login(user);

        return user.ToReadModel();
    }

    [HttpPut("me/password")]
    public async Task<ActionResult> ChangePassword([FromBody] ChangePasswordRequest request)
    {
        var user = await context.Users.SingleAsync(u => u.Username == User.Identity!.Name);
        if (!BCrypt.Net.BCrypt.Verify(request.OldPassword, user.PasswordHash))
        {
            return Unauthorized();
        }

        user.PasswordHash = BCrypt.Net.BCrypt.HashPassword(request.NewPassword);
        await context.SaveChangesAsync();

        return Ok();
    }

    [HttpGet("")]
    public async Task<ActionResult<IReadOnlyList<UserReadModel>>> GetUsers()
    {
        var users = await context.Users.ToListAsync();

        return users.Select(u => u.ToReadModel()).ToList();
    }

    [HttpDelete("{id:guid}")]
    public async Task<ActionResult> DeleteUser(Guid id)
    {
        var user = await context.Users.FindAsync(id);
        if (user == null)
        {
            return NotFound();
        }

        context.Users.Remove(user);
        await context.SaveChangesAsync();

        return Ok();
    }
}